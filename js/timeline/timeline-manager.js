/**
 * Timeline Manager - Core Class
 * 
 * This is the heart of the timeline extension
 * Manages all UI, interactions, virtualization, and state
 * 
 * Responsibilities:
 * - Timeline UI injection and management
 * - Marker calculation and rendering
 * - Event handling (click, hover, long-press)
 * - Scroll synchronization
 * - Tooltip management
 * - Star persistence
 * - Virtual rendering for performance
 */

class TimelineRouteRows {
    constructor() {
        this.owners = new WeakMap();
    }

    key(adapter, href) {
        try {
            const url = typeof URL !== 'undefined'
                ? new URL(href, 'https://localhost')
                : { origin: '', pathname: typeof location !== 'undefined' ? (location.pathname || '') : '', href: String(href || '') };
            const id = adapter.getTimelineRouteId?.(url) ?? adapter.extractConversationId?.(url.pathname, url);
            return id ? `${url.origin}:${id}` : url.href;
        } catch {
            return String(href || '');
        }
    }

    filter(adapter, elements, route) {
        if (adapter.filterTimelineUserElements) return adapter.filterTimelineUserElements(elements);
        const visible = elements.filter(element => element.isConnected !== false
            && element.getClientRects?.().length !== 0
            && !element.closest?.('[hidden], [aria-hidden="true"], [inert]'));
        const confirmedRows = adapter.getTimelineConfirmedRows?.(visible);
        return visible.filter(element => {
            if (confirmedRows?.has(element)) return true;
            const previous = this.owners.get(element);
            if (!previous || previous.route === route) return true;
            const id = this.rowId(adapter, element);
            if (previous.id !== id) return true;
            const hasConfirmedIdentity = adapter.getTimelineConfirmedRows && adapter.getTimelineDomRowId?.(element);
            return !hasConfirmedIdentity && previous.text !== this.rowText(element);
        });
    }

    remember(adapter, elements, route, { initial = false, previousElements = [] } = {}) {
        if (adapter.filterTimelineUserElements || elements.length === 0) return false;
        const rows = elements.map(element => ({
            element, route, text: this.rowText(element), id: this.rowId(adapter, element)
        }));
        const confirmedRows = adapter.getTimelineConfirmedRows?.(elements);
        const matchesOwner = (owner, row) =>
            owner?.route === route && owner.id === row.id && owner.text === row.text;
        const hasAnchor = rows.some(row => confirmedRows?.has(row.element)
            || matchesOwner(this.owners.get(row.element), row));
        const isSameTranscript = rows.length === previousElements.length
            && rows.every((row, index) => matchesOwner(this.owners.get(previousElements[index]), row));
        if (!initial && !hasAnchor && !isSameTranscript) return false;
        for (const { element, ...owner } of rows) this.owners.set(element, owner);
        return true;
    }

    rowId(adapter, element) {
        return adapter.getTimelineDomRowId?.(element) ?? adapter.generateTurnId?.(element, 0);
    }

    rowText(element) {
        const labelSelector = '.ait-chat-time-label';
        if (!element.cloneNode || !element.querySelector(labelSelector)) return element.textContent;
        const copy = element.cloneNode(true);
        copy.querySelectorAll(labelSelector).forEach(label => label.remove());
        return copy.textContent;
    }
}

class TimelineManager {
    constructor(adapter, routeRows = new TimelineRouteRows()) {
        if (!adapter) {
            throw new Error('TimelineManager requires a SiteAdapter');
        }
        this.adapter = adapter;
        this._pageUrl = typeof location !== 'undefined' ? (location.href || '') : '';
        this._routeRows = routeRows;
        this._rowRoute = routeRows.key(adapter, this._pageUrl);
        this._rowScope = null;
        this._ownedTimelineRows = [];
        this._apiTimelineMode = false;
        this._capturedIndexesStable = null;
        this._markerNavigationController = null;
        this._nodeNavigationTask = null;
        this.scrollContainer = null;
        this.conversationContainer = null;
        this.markers = [];
        this.activeTurnId = null;
        this.ui = { timelineBar: null, tooltip: null, track: null, trackContent: null, tempPinBtn: null, autoSendImageUploadToggle: null };
        
        // ✅ 上次渲染时的节点状态（用于变化检测，决定是否需要重新计算）
        this._renderedNodeCount = 0;
        this._renderedNodeIds = new Set();
        this._timelineStructureSelector = '';
        this._timelineStructureAttributeFilter = [];

        this.mutationObserver = null;
        this.resizeObserver = null;
        this.intersectionObserver = null;
        this.visibleUserTurns = new Set();
        
        // DOMObserverManager 取消订阅函数
        this._unsubscribeDomCheck = null;  // 合并 hideState + conflicting
        this._timelineVisibilityFastObserver = null;
        this._timelineVisibilityTargetObserver = null;
        this._timelineVisibilityObservedTargets = new Set();
        this._timelineVisibilityTimer = null;
        this._unsubscribeTheme = null;
        this._unsubscribeCapturedChatsData = null;
        
        // Event handlers
        this.onTimelineBarClick = null;
        this.onScroll = null;
        this.onTimelineBarOver = null;
        this.onTimelineBarOut = null;
        this.onTimelineBarFocusIn = null;
        this.onTimelineBarFocusOut = null;
        // ✅ 移除：tooltip hover 事件由 GlobalTooltipManager 管理
        this.onWindowResize = null;
        this.onTimelineWheel = null;
        this.onStorage = null;
        this.onVisualViewportResize = null;
        this.onPageHide = null;
        this.onBeforeUnload = null;
        this.onVisibilityChange = null;
        this.onPotentialSendClick = null;
        this.onPotentialSendKeyDown = null;
        this.onPotentialSendPointerDown = null;
        this.onPotentialSendSubmit = null;
        this.onUserScrollIntent = null;
        this.onAutoSendImageUploadChange = null;
        this.onAutoSendImageUploadCandidate = null;
        this.onAutoSendImageUploadsToggleClick = null;
        this.onAutoSendImageUploadsToggleMouseEnter = null;
        this.onAutoSendImageUploadsToggleMouseLeave = null;
        this.scrollPositionSaveTimer = null;
        // ✅ 长按相关事件处理器
        this.startLongPress = null;
        this.checkLongPressMove = null;
        this.cancelLongPress = null;
        // ✅ 键盘导航
        this.onKeyDown = null;
        // ✅ 键盘导航功能启用状态（内存缓存，默认开启）
        this.arrowKeysNavigationEnabled = true;
        // ✅ 平台设置（内存缓存）
        this.platformSettings = {};
        // ✅ 时间轴激活节点颜色设置（内存缓存）
        this.timelineActiveColorByPlatform = {};
        // Timers and RAF IDs
        this.scrollRafId = null;
        this._scrollNavigation = null;
        this._scrollNavigationVersion = 0;
        this.activeChangeTimer = null;
        // ✅ 移除：tooltipHideTimer 由 GlobalTooltipManager 管理
        this.showRafId = null;
        this.resizeIdleTimer = null;
        this.resizeIdleRICId = null;
        this.zeroTurnsTimer = null;
        
        // Active state management
        this.lastActiveChangeTime = 0;
        this.pendingActiveId = null;
        
        // Tooltip and measurement
        this.measureEl = null;
        this.truncateCache = new Map();
        this.measureCanvas = null;
        this.measureCtx = null;
        
        // ✅ 优化：Tooltip 配置缓存（避免频繁读取 CSS 变量）
        this.tooltipConfigCache = null;
        
        // ✅ 优化：Tooltip 更新防抖（快速移动时避免闪烁）
        this.tooltipUpdateDebounceTimer = null;

        // Long-canvas scrollable track (Linked mode)
        this.scale = 1;
        this.contentHeight = 0;
        this.yPositions = [];
        this.visibleRange = { start: 0, end: -1 };
        this.firstUserTurnOffset = 0;
        this.contentSpanPx = 1;
        this.usePixelTop = false;
        this._cssVarTopSupported = null;

        // ✅ 紧凑模式状态
        this.isCompactMode = false;
        
        // ✅ 节点激活配置
        this.ACTIVATE_AHEAD = 120; // 提前激活距离（像素）：scrollTop >= offsetTop - 120 时激活
        // 注：滚动偏移量已移至 adapter.getScrollOffset()，各平台可自定义

        // Markers and rendering
        this.markersVersion = 0;

        this.debouncedRecalculateAndRender = this.debounce(this.recalculateAndRenderMarkers, TIMELINE_CONFIG.DEBOUNCE_DELAY, 500);

        // Star/Highlight feature state
        this.starred = new Set();
        this.markerMap = new Map();
        this.conversationId = this.adapter.extractConversationId(location.pathname);
        // 临时存储加载的收藏 index（在 markers 创建前）
        this.starredIndexes = new Set();
        
        // ✅ 临时 Pin 功能状态：只保存在当前页面内存中，不写入 chrome.storage
        this.temporaryPin = null;
        this.pinNavigationActive = false;
        this.PIN_NAVIGATION_TOLERANCE = 4;
        this.pendingAutoBottomJump = null;
        this.autoBottomJumpFlash = null;
        this.autoBottomJumpFlashTimer = null;
        this._lastScrollSnapshot = null;
        this._lastPreBottomScrollSnapshot = null;
        this._pendingMessageSendSnapshot = null;
        this._lastUserScrollIntentAt = 0;
        this._initialNavigationHandled = false;
        this._savedScrollPositionRestored = false;
        this.AUTO_BOTTOM_JUMP_CONFIRM_MS = 6000;
        this.AUTO_BOTTOM_JUMP_PENDING_MS = 15000;
        this.AUTO_BOTTOM_JUMP_PRE_SNAPSHOT_MS = 2500;
        this.AUTO_BOTTOM_JUMP_SEND_SNAPSHOT_MS = 15000;
        this.AUTO_BOTTOM_JUMP_MIN_DELTA = 80;
        this.AUTO_BOTTOM_JUMP_BOTTOM_TOLERANCE = 48;
        this.SCROLL_POSITION_SAVE_DELAY = 750;
        this.pinned = new Set();
        this.pinnedIndexes = new Set();

        // 上传图片后自动发送：暂时下线。保留实现，重新开放时只需切换此产品开关。
        this.autoSendImageUploadsAvailable = false;
        this.autoSendImageUploadsEnabled = false;
        this._pendingAutoSendImageUpload = null;
        this._autoSendImageUploadTimer = null;
        this.AUTO_SEND_IMAGE_UPLOAD_INITIAL_DELAY = 300;
        this.AUTO_SEND_IMAGE_UPLOAD_CHECK_DELAY = 250;
        this.AUTO_SEND_IMAGE_UPLOAD_TIMEOUT = 45000;
        
        // ✅ URL 到网站信息的映射字典（包含名称和 logo）
        // 使用 constants.js 中的函数生成 siteNameMap（在 init() 中异步填充）
        this.siteNameMap = {};
        this._currentPlatform = null;
        
        // ✅ 文件夹管理器（用于收藏功能）
        this.folderManager = null;
        this._destroyed = false;
        this._folderManagerInitTimer = null;
        this._initialRenderTimer = null;
        this._initialSecondRenderTimer = null;
        this._initialStarredBtnRaf1 = null;
        this._initialStarredBtnRaf2 = null;
        // 延迟初始化，确保 FolderManager 类已加载
        this._folderManagerInitTimer = setTimeout(() => {
            this._folderManagerInitTimer = null;
            if (this._destroyed) return;
            if (typeof FolderManager !== 'undefined') {
                this.folderManager = new FolderManager(StorageAdapter);
            }
        }, 0);

        // ✅ 健康检查定时器
        this.healthCheckInterval = null;

    }

    getTimelineFeatures() {
        return this.adapter.getFeatures?.() || this._currentPlatform?.features || {};
    }

    _getMessageRect(element) {
        return this.adapter.getTimelineMessageRect?.(element) || element.getBoundingClientRect();
    }

    _getMessageHeight(element) {
        return this.adapter.getTimelineMessageRect?.(element)?.height ?? (element.offsetHeight || 0);
    }

    _getScrollViewportTop() {
        const container = this.scrollContainer;
        if (container === window || container === document.scrollingElement
            || container === document.documentElement || container === document.body) return 0;
        return container.getBoundingClientRect().top + (container.clientTop || 0);
    }

    _getMessageContentTop(element) {
        return this._getMessageRect(element).top - this._getScrollViewportTop() + this._getScrollTop();
    }

    captureScrollAnchor(scrollTop = this._getScrollTop(), captureQuestion = false) {
        if (!this.scrollContainer) return null;
        const turns = this.adapter.getTimelineTurns?.() || [];
        const readingLine = scrollTop + (this.adapter.getScrollOffset?.() || 0);
        // Turns follow document order. Avoid measuring every historical turn on
        // each scroll frame in a long conversation.
        let low = 0;
        let high = turns.length - 1;
        let index = -1;
        while (low <= high) {
            const middle = (low + high) >>> 1;
            if (this._getMessageContentTop(turns[middle]) <= readingLine) {
                index = middle;
                low = middle + 1;
            } else high = middle - 1;
        }
        const element = turns[index];
        const key = element && this.adapter.getTimelineTurnKey?.(element, turns);
        if (!key) return null;
        const anchor = { key, offset: scrollTop - this._getMessageContentTop(element) };
        if (captureQuestion) {
            const questionId = this.adapter.getTimelineReadingQuestionId?.(turns, index, id => this.markerMap.has(id));
            if (questionId) anchor.questionId = questionId;
        }
        return anchor;
    }

    resolveScrollAnchor(anchor) {
        if (!anchor?.key || !Number.isFinite(anchor.offset)) return null;
        const element = this.adapter.findTimelineTurn?.(anchor.key);
        return element ? { element, scrollTop: this._getMessageContentTop(element) + anchor.offset } : null;
    }

    restoreScrollAnchor(anchor, fallbackScrollTop, onResolved) {
        const resolved = this.resolveScrollAnchor(anchor);
        this.setScrollTop(resolved?.scrollTop ?? fallbackScrollTop);
        if (anchor?.key && Number.isFinite(anchor.offset) && this.adapter.findTimelineTurn) {
            let element = resolved?.element;
            let nextLookup = Date.now() + 100;
            this._startScrollNavigation(() => {
                if (!element?.isConnected && Date.now() >= nextLookup) {
                    element = this.adapter.findTimelineTurn(anchor.key);
                    nextLookup = Date.now() + 100;
                }
                if (!element?.isConnected) return null;
                const scrollTop = this._getMessageContentTop(element) + anchor.offset;
                onResolved?.(scrollTop);
                return scrollTop;
            }, 0);
        }
        return resolved?.scrollTop ?? fallbackScrollTop;
    }

    isCurrentPage() {
        return !this._destroyed && (!this._pageUrl || typeof location === 'undefined' || !location.href || this._pageUrl === location.href);
    }

    _collectUserTurnElements({ scope = document, forcePrepare = false, reason = '' } = {}) {
        this.adapter.prepareTimelineNodes?.({ force: forcePrepare, reason });
        const selector = this.adapter.getUserMessageSelector();
        if (!selector) return { selector: '', userTurnElements: [] };

        let userTurnElements = [];
        try {
            userTurnElements = this.adapter.getUserMessageElements
                ? this.adapter.getUserMessageElements(scope) : Array.from(scope.querySelectorAll(selector));
        } catch {}
        userTurnElements = this._routeRows.filter(this.adapter, userTurnElements, this._rowRoute);
        return { selector, userTurnElements };
    }

    _rememberTimelineRows(elements, initial = false) {
        const retained = this._rowScope ? elements.filter(element => this._rowScope.contains(element)) : [];
        const rows = retained.length ? retained : elements;
        if (this._routeRows.remember(this.adapter, rows, this._rowRoute, {
            initial, previousElements: this._ownedTimelineRows
        })) {
            this._ownedTimelineRows = rows;
            if (!retained.length) this._rowScope = this.conversationContainer;
        }
    }

    async init() {
        this._currentPlatform = await getCurrentPlatform();
        if (!this.isCurrentPage()) return false;
        this.siteNameMap = await getSiteNameMap();
        if (!this.isCurrentPage()) return false;

        const elementsFound = await this.findCriticalElements();
        if (!this.isCurrentPage() || !elementsFound) return false;
        this.cleanupScrollPadding();
        
        // ✅ 同步深色模式状态到 html 元素
        this.syncDarkModeClass();

        if (this.autoSendImageUploadsAvailable) {
            await this.loadAutoSendImageUploadsState();
        } else {
            this.autoSendImageUploadsEnabled = false;
        }
        if (this._destroyed) return false;
        
        this.injectTimelineUI();
        this.setupEventListeners();
        this.setupObservers();
        
        // Load persisted star markers for current conversation
        this.conversationId = this.adapter.extractConversationId(location.pathname);
        await this.loadStars();
        if (this._destroyed) return false;
        // ✅ 加载标记数据
        await this.loadPins();
        if (this._destroyed) return false;
        // ✅ 加载键盘导航功能状态
        await this.loadArrowKeysNavigationState();
        // ✅ 加载平台设置
        await this.loadPlatformSettings();
        if (this._destroyed) return false;
        // ✅ 加载激活节点颜色设置
        await this.loadTimelineActiveColorSettings();
        if (this._destroyed) return false;
        this.applyTimelineActiveColor();
        
        // Trigger initial rendering after a short delay to ensure DOM is stable
        // This fixes the bug where nodes don't appear until scroll
        this._initialRenderTimer = setTimeout(async () => {
            this._initialRenderTimer = null;
            if (this._destroyed) return;
            this.recalculateAndRenderMarkers();
            // 初始化后手动触发一次滚动同步，确保激活状态正确
            this.scheduleScrollSync();
            
            // ✅ 延迟二次计算：页面初始化后某些元素可能还没展开
            this._initialSecondRenderTimer = setTimeout(() => {
                this._initialSecondRenderTimer = null;
                if (!this._destroyed) {
                    this.recalculateAndRenderMarkers();
                }
            }, 500);
            
            // ✅ 等待时间轴渲染完成后，再显示收藏按钮
            // 使用双重 requestAnimationFrame 确保浏览器完成绘制
            this._initialStarredBtnRaf1 = requestAnimationFrame(() => {
                this._initialStarredBtnRaf1 = null;
                if (this._destroyed) return;
                this._initialStarredBtnRaf2 = requestAnimationFrame(async () => {
                    this._initialStarredBtnRaf2 = null;
                    if (this._destroyed) return;
                    // 此时浏览器已经完成时间轴的渲染
                    await this.updateStarredBtnVisibility();
                });
            });
            
            // ✅ 启动健康检查
            if (!this._destroyed) this.startHealthCheck();
        }, TIMELINE_CONFIG.INITIAL_RENDER_DELAY);

        return true;
    }
    
    async findCriticalElements() {
        let prepared = this._collectUserTurnElements({
            scope: document,
            forcePrepare: true,
            reason: 'initialization'
        });
        let firstTurn = prepared.userTurnElements[0] || null;
        if (!firstTurn) {
            if (await this.waitForElement(prepared.selector)) {
                prepared = this._collectUserTurnElements({
                    scope: document,
                    forcePrepare: true,
                    reason: 'initialization-ready'
                });
                firstTurn = prepared.userTurnElements[0] || null;
            }
        }
        if (!firstTurn || !this.isCurrentPage()) return false;
        
        this.conversationContainer = this.adapter.findConversationContainer(firstTurn, {
            messageSelector: prepared.selector,
            userTurnElements: prepared.userTurnElements
        });
        if (!this.conversationContainer?.contains(firstTurn)) return false;

        let parent = this.conversationContainer;
        while (parent && parent !== document.body) {
            const style = window.getComputedStyle(parent);
            const overflowY = style.overflowY;
            if (overflowY === 'auto' || overflowY === 'scroll') {
                this.scrollContainer = parent;
                break;
            }
            parent = parent.parentElement;
        }
        
        // 如果没找到滚动容器，使用 document 作为备用（通用方案）
        if (!this.scrollContainer) {
            this.scrollContainer = document.scrollingElement || document.documentElement || document.body;
        }

        if (this.isCurrentPage() && this.scrollContainer) {
            const elements = prepared.userTurnElements.filter(element =>
                this.conversationContainer.contains(element)
            );
            this._rememberTimelineRows(elements, true);
            this.adapter.rememberTimelineTranscript?.(elements);
        }
        
        return this.scrollContainer !== null;
    }
    
    injectTimelineUI() {
        // ✅ 创建或获取包装容器
        let wrapper = document.querySelector('.ait-chat-timeline-wrapper');
        if (!wrapper) {
            wrapper = document.createElement('div');
            wrapper.className = 'ait-chat-timeline-wrapper';
            document.body.appendChild(wrapper);
        }
        this.ui.wrapper = wrapper;
        
        // Idempotent: ensure bar exists, then ensure track + content exist
        let timelineBar = wrapper.querySelector('.ait-chat-timeline-bar');
        if (!timelineBar) {
            timelineBar = document.createElement('div');
            timelineBar.className = 'ait-chat-timeline-bar';
            wrapper.appendChild(timelineBar);
        }
        this.ui.timelineBar = timelineBar;
        this.applyTimelineActiveColor();
        this.applyTimelineBarBackground?.();
        this.applyTimelineZIndex?.();
        this.injectAutoSendImageUploadToggle(wrapper, timelineBar);
        
        // Apply site-specific position from adapter to wrapper
        const position = this.adapter.getTimelinePosition();
        if (position) {
            if (position.top) wrapper.style.top = position.top;
            
            // ✅ 支持左右两侧定位
            if (position.right) {
                wrapper.style.right = position.right;
                wrapper.style.left = 'auto'; // 清除可能存在的 left 样式
            } else if (position.left) {
                wrapper.style.left = position.left;
                wrapper.style.right = 'auto'; // 清除可能存在的 right 样式
            }
            
            if (position.bottom) {
                // ✅ 修复：确保高度至少为 200px，避免窗口太小导致时间轴高度为 0
                // 使用 max() 函数确保即使 calc 结果为负数，也会有最小高度
                timelineBar.style.height = `max(200px, calc(100vh - ${position.top} - ${position.bottom}))`;
            }
        }
        // Track + content
        let track = this.ui.timelineBar.querySelector('.ait-timeline-track');
        if (!track) {
            track = document.createElement('div');
            track.className = 'ait-timeline-track';
            this.ui.timelineBar.appendChild(track);
        }
        let trackContent = track.querySelector('.ait-timeline-track-content');
        if (!trackContent) {
            trackContent = document.createElement('div');
            trackContent.className = 'ait-timeline-track-content';
            track.appendChild(trackContent);
        }
        this.ui.track = track;
        this.ui.trackContent = trackContent;
        
        // ✅ 重新设计：测量元素应该模拟内容区的样式
        if (!this.measureEl) {
            const m = document.createElement('div');
            m.setAttribute('aria-hidden', 'true');
            m.style.position = 'fixed';
            m.style.left = '-9999px';
            m.style.top = '0px';
            m.style.visibility = 'hidden';
            m.style.pointerEvents = 'none';
            
            // ✅ 关键：模拟 tooltip 内容区的样式（使用固定值）
            Object.assign(m.style, {
                fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
                fontSize: '13px',
                lineHeight: '18px',
                // ✅ 内容区的 padding（重要！）
                padding: '10px 12px',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxWidth: 'none',
                display: 'block',
            });
            
            document.body.appendChild(m);
            this.measureEl = m;
        }
        // Create canvas for text layout based truncation (primary)
        if (!this.measureCanvas) {
            this.measureCanvas = document.createElement('canvas');
            this.measureCtx = this.measureCanvas.getContext('2d');
        }
        
        // ✅ 优化：延迟到下一帧缓存 CSS 变量（确保样式已应用）
        requestAnimationFrame(() => {
            this.cacheTooltipConfig();
        });
        
        // Questions 入口从时间轴移除；同时清理热更新前可能遗留的旧按钮。
        wrapper.querySelector('.ait-question-list-btn')?.remove();
        this.ui.questionListBtn = null;

        // ✅ 添加收藏按钮（在 timeline-bar 下方 10px 处，垂直居中对齐）
        let starredBtn = document.querySelector('.timeline-starred-btn');
        if (!starredBtn) {
            starredBtn = document.createElement('button');
            starredBtn.className = 'timeline-starred-btn';
            starredBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
            starredBtn.setAttribute('aria-label', chrome.i18n.getMessage('hkjvnr'));
            // ✅ 初始状态：隐藏，等时间轴渲染完成后再显示
            starredBtn.style.display = 'none';
            
            // 鼠标悬停事件 - 使用全局 Tooltip 管理器
            starredBtn.addEventListener('mouseenter', async () => {
                window.globalTooltipManager.show(
                    'starred-btn',
                    'button',
                    starredBtn,
                    chrome.i18n.getMessage('vnkxpm'),
                    { placement: 'left' }
                );
            });
            
            starredBtn.addEventListener('mouseleave', () => {
                window.globalTooltipManager.hide();
            });
            
            // ✅ 将收藏按钮添加到包装容器内（时间轴的兄弟元素）
            wrapper.appendChild(starredBtn);
        }
        // 如果按钮已存在，直接复用，保留原有事件监听器
        this.ui.starredBtn = starredBtn;
        
        // ✅ 添加临时 Pin 按钮（替换原闪记入口）
        if (this.getTimelineFeatures()?.timeline_tooltipActions === true) {
            let tempPinBtn = document.querySelector('.ait-temp-pin-btn');
            if (!tempPinBtn) {
                tempPinBtn = document.createElement('button');
                tempPinBtn.className = 'ait-temp-pin-btn';
                tempPinBtn.type = 'button';
                tempPinBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z"/></svg>';
                tempPinBtn.setAttribute('aria-label', chrome.i18n.getMessage('pinChatAction') || 'Pin chat');
                tempPinBtn.setAttribute('aria-keyshortcuts', 'Alt+q');
                tempPinBtn.style.display = 'flex';

                tempPinBtn.addEventListener('mouseenter', () => {
                    window.globalTooltipManager.show(
                        'temp-pin-btn',
                        'button',
                        tempPinBtn,
                        `${tempPinBtn.getAttribute('aria-label') || 'Pin chat'} (Alt + Q)`,
                        { placement: 'left' }
                    );
                });

                tempPinBtn.addEventListener('mouseleave', () => {
                    window.globalTooltipManager.hide();
                });

                wrapper.appendChild(tempPinBtn);
            }
            this.ui.tempPinBtn = tempPinBtn;
            this.ui.tempPinBtn.style.display = 'flex';
            this.updateTempPinButtonState();
        }
        
        // ✅ 收藏按钮使用相对定位，不需要动态计算位置
        
    }

    injectAutoSendImageUploadToggle(wrapper, timelineBar) {
        if (!this.autoSendImageUploadsAvailable) {
            wrapper?.querySelector('.ait-auto-send-upload-toggle')?.remove();
            this.ui.autoSendImageUploadToggle = null;
            return;
        }
        const inputSelector = this.adapter.getImageUploadInputSelector?.();
        if (!inputSelector || !wrapper || !timelineBar) return;

        let toggle = wrapper.querySelector('.ait-auto-send-upload-toggle');
        if (!toggle) {
            toggle = document.createElement('button');
            toggle.className = 'ait-auto-send-upload-toggle';
            toggle.type = 'button';
            toggle.setAttribute('role', 'switch');
            toggle.setAttribute('aria-label', '上传图片后自动发送');
            toggle.innerHTML = `
                <span class="ait-auto-send-upload-toggle-icon" aria-hidden="true">
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="3" y="3" width="18" height="18" rx="2"/>
                        <circle cx="8.5" cy="8.5" r="1.5"/>
                        <path d="M21 15l-5-5L5 21"/>
                    </svg>
                </span>
                <span class="ait-auto-send-upload-toggle-track" aria-hidden="true">
                    <span class="ait-auto-send-upload-toggle-knob"></span>
                </span>
            `;
        }

        wrapper.insertBefore(toggle, timelineBar);
        this.ui.autoSendImageUploadToggle = toggle;
        this.updateAutoSendImageUploadToggleState();
    }
    
    // ✅ 收起/展开按钮的 SVG 图标常量
    static TOGGLE_ICON_COLLAPSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="13 17 18 12 13 7"></polyline><polyline points="6 17 11 12 6 7"></polyline></svg>'; // >> 收起
    static TOGGLE_ICON_EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="11 17 6 12 11 7"></polyline><polyline points="18 17 13 12 18 7"></polyline></svg>'; // << 展开
    
    /**
     * ✅ 注入时间轴收起/展开切换按钮
     */
    injectToggleButton() {
        // 已存在则跳过
        if (this.ui.toggleBtn) return;
        
        let toggleBtn = document.querySelector('.timeline-toggle-btn');
        const isNewlyCreated = !toggleBtn;
        
        if (isNewlyCreated) {
            toggleBtn = document.createElement('button');
            toggleBtn.className = 'timeline-toggle-btn';
            toggleBtn.innerHTML = TimelineManager.TOGGLE_ICON_COLLAPSE; // 默认展开状态，显示 >> 收起按钮
            
            // ✅ 使用事件委托（解决长时间停留后事件失效问题）
            window.eventDelegateManager.on('click', '.timeline-toggle-btn', () => {
                this.toggleTimelineVisibility();
            });
            
            // hover 事件由 setupToggleButtonHover 统一管理
            
            document.body.appendChild(toggleBtn);
        }
        
        this.ui.toggleBtn = toggleBtn;
        
        // 只在首次创建时恢复状态和绑定 wrapper hover 事件
        if (isNewlyCreated) {
            this.restoreTimelineVisibility();
            this.setupToggleButtonHover();
        }
    }
    
    /**
     * ✅ 设置 wrapper hover 时显示收起按钮
     * 优化：显示后3秒内如果用户未 hover 到按钮上，自动隐藏
     * 
     * 使用事件委托解决页面长时间停留后事件失效的问题
     */
    setupToggleButtonHover() {
        if (!this.ui.wrapper || !this.ui.toggleBtn) return;
        
        // 使用实例属性存储定时器
        this._autoHideTimer = null;
        
        // 清除自动隐藏定时器
        const clearAutoHideTimer = () => {
            if (this._autoHideTimer) {
                clearTimeout(this._autoHideTimer);
                this._autoHideTimer = null;
            }
        };
        
        // 隐藏按钮
        const hideButton = () => {
            clearAutoHideTimer();
            if (this.ui.toggleBtn) {
                this.ui.toggleBtn.classList.remove('visible');
            }
        };
        
        // 1. 鼠标进入时间轴：显示按钮，启动3秒自动隐藏
        this.ui.wrapper.addEventListener('mouseenter', () => {
            if (!this.ui.wrapper || !this.ui.toggleBtn) return;
            
            // 只有时间轴展开时且应该显示按钮时才需要通过 hover 显示按钮
            if (!this.ui.wrapper.classList.contains('ait-collapsed') && this.shouldShowCollapseButton()) {
                clearAutoHideTimer();
                this.ui.toggleBtn.classList.add('visible');
                
                // 3秒后自动隐藏（如果用户没有 hover 到按钮上）
                this._autoHideTimer = setTimeout(() => {
                    if (this.ui.toggleBtn && !this.ui.toggleBtn.matches(':hover')) {
                        hideButton();
                    }
                }, 3000);
            }
        });
        
        // 2. 鼠标离开时间轴：延迟隐藏，避免鼠标移到按钮时闪烁
        this.ui.wrapper.addEventListener('mouseleave', () => {
            if (!this.ui.toggleBtn) return;
            
            setTimeout(() => {
                // 如果鼠标已经在 toggleBtn 上，不移除
                if (this.ui.toggleBtn && !this.ui.toggleBtn.matches(':hover')) {
                    hideButton();
                }
            }, 50);
        });
        
        // 3. 鼠标进入按钮：取消自动隐藏
        this.ui.toggleBtn.addEventListener('mouseenter', () => {
            clearAutoHideTimer();
            this.showToggleButtonTooltip();
        });
        
        // 4. 鼠标离开按钮：隐藏
        this.ui.toggleBtn.addEventListener('mouseleave', () => {
            if (!this.ui.wrapper || !this.ui.toggleBtn) return;
            window.globalTooltipManager?.hide();
            
            // 如果鼠标回到 wrapper 上，重新启动定时器
            if (this.ui.wrapper.matches(':hover')) {
                this._autoHideTimer = setTimeout(() => {
                    if (this.ui.toggleBtn && !this.ui.toggleBtn.matches(':hover')) {
                        hideButton();
                    }
                }, 3000);
            } else {
                hideButton();
            }
        });
    }

    showToggleButtonTooltip() {
        if (!this.ui.wrapper || !this.ui.toggleBtn || !window.globalTooltipManager) return;
        const isCollapsed = this.ui.wrapper.classList.contains('ait-collapsed');
        const text = isCollapsed
            ? (chrome.i18n.getMessage('timelineToggleExpandTooltip') || '展开时间轴')
            : (chrome.i18n.getMessage('timelineToggleCollapseTooltip') || '收起时间轴');
        window.globalTooltipManager.show(
            'timeline-toggle',
            'button',
            this.ui.toggleBtn,
            text,
            { placement: 'left', showDelay: 200 }
        );
    }
    
    /**
     * ✅ 判断是否应该显示收起按钮
     * 条件：消息体右侧距离浏览器右边框 < n px
     */
    shouldShowCollapseButton() {
        try {
            const selector = this.adapter.getUserMessageSelector();
            if (!selector || !this.conversationContainer) return true;
            
            // 只查第一个消息体，所有消息布局一致
            const firstMsg = this.conversationContainer.querySelector(selector);
            if (!firstMsg) return true;
            
            const rect = this._getMessageRect(firstMsg);
            if (rect.width === 0) return true; // 不可见时默认显示
            
            // 计算距离浏览器右边框的距离
            const distanceToRight = window.innerWidth - rect.right;
            
            // 距离小于 n px 时显示收起按钮
            return distanceToRight < 200;
        } catch (e) {
            return true;
        }
    }
    
    /**
     * ✅ 切换时间轴显示/隐藏（用户点击时调用）
     */
    toggleTimelineVisibility() {
        if (!this.ui.wrapper || !this.ui.toggleBtn) return;
        
        const isCollapsed = this.ui.wrapper.classList.toggle('ait-collapsed');
        this.updateToggleButtonIcon(isCollapsed);
        
        // 保存状态到 chrome.storage.local，并通过 _ 前缀排除云同步
        try {
            chrome.storage.local.set({ _aitTimelineCollapsed: isCollapsed });
        } catch (e) {}
    }
    
    /**
     * ✅ 恢复时间轴显示状态（初始化时调用）
     */
    async restoreTimelineVisibility() {
        try {
            const result = await chrome.storage.local.get('_aitTimelineCollapsed');
            const value = result?._aitTimelineCollapsed;
            const isCollapsed = value === true || value === '1';
            if (isCollapsed && this.ui.wrapper && this.ui.toggleBtn) {
                this.ui.wrapper.classList.add('ait-collapsed');
                this.updateToggleButtonIcon(true);
            }
        } catch (e) {}
    }
    
    /**
     * ✅ 更新切换按钮图标
     */
    updateToggleButtonIcon(isCollapsed) {
        if (!this.ui.toggleBtn) return;
        this.ui.toggleBtn.innerHTML = isCollapsed ? TimelineManager.TOGGLE_ICON_EXPAND : TimelineManager.TOGGLE_ICON_COLLAPSE;
        this.ui.toggleBtn.classList.toggle('collapsed', isCollapsed);
    }
    
    /**
     * ✅ 缓存 Tooltip 的 CSS 变量配置
     * 使用固定值，与 CSS 中的 .timeline-tooltip 样式保持一致
     */
    cacheTooltipConfig() {
        try {
            // ✅ 使用固定值（与 CSS 变量的默认值一致）
            this.tooltipConfigCache = {
                arrowOut: 6,   // --timeline-tooltip-arrow-outside
                baseGap: 12,   // --timeline-tooltip-gap-visual
                boxGap: 8,     // --timeline-tooltip-gap-box
                lineH: 18,     // --timeline-tooltip-lh
                padY: 10,      // --timeline-tooltip-pad-y
                borderW: 1,    // --timeline-tooltip-border-w
                maxW: 288,     // --timeline-tooltip-max
            };
        } catch (e) {
            // 使用默认值
            this.tooltipConfigCache = {
                arrowOut: 6,
                baseGap: 12,
                boxGap: 8,
                lineH: 18,
                padY: 10,
                borderW: 1,
                maxW: 288,
            };
        }
    }

    updateHistoryLoadingIndicator() {
        const bar = this.ui?.timelineBar;
        const dataLoading = this.adapter.isTimelineHistoryLoading?.() === true;
        const renderPending = this.adapter.isTimelineHistoryRenderPending?.(this.markers) === true;
        const requested = dataLoading || renderPending;
        if (!bar) return;
        const indicator = bar.querySelector('.ait-timeline-history-loading');
        if (!requested) {
            indicator?.remove();
            return;
        }
        if (indicator) return;
        const loading = document.createElement('span');
        loading.className = 'ait-timeline-history-loading';
        const label = (typeof TimelineI18n !== 'undefined' && TimelineI18n.getMessage('timelineHistoryLoading')) || '正在加载更多提问…';
        loading.title = label;
        loading.setAttribute('role', 'status');
        loading.setAttribute('aria-label', label);
        bar.appendChild(loading);
    }

    _findMarkerByNodeKey(nodeKey) {
        if (nodeKey === null || nodeKey === undefined) return null;
        if (typeof nodeKey === 'number' && this._apiTimelineMode
            && this.adapter.areTimelineIndexesStable?.() === false) return null;
        if (this.adapter.findMarkerByStoredIndex) {
            return this.adapter.findMarkerByStoredIndex(nodeKey, this.markers, this.markerMap);
        }
        if (this.adapter.generateTurnIdFromIndex) {
            const turnId = this.adapter.generateTurnIdFromIndex(nodeKey);
            const marker = this.markerMap.get(turnId);
            if (marker) return marker;
        }
        if (typeof nodeKey === 'number' && nodeKey >= 0 && nodeKey < this.markers.length) {
            return this.markers[nodeKey];
        }
        return null;
    }

    _syncCapturedMarkerStates() {
        if (!this._apiTimelineMode || !this.markers.length) return;
        const indexesStable = this.adapter.areTimelineIndexesStable?.() !== false;
        const starred = new Set();
        const pinned = new Set();
        this.markers.forEach((marker, index) => {
            const key = this.adapter.extractIndexFromTurnId?.(marker.id);
            const isStarred = (typeof key === 'string' && this.starredIndexes.has(key))
                || (indexesStable && (this.starredIndexes.has(key) || this.starredIndexes.has(index)));
            marker.starred = isStarred;
            if (isStarred) starred.add(marker.id);
            marker.dotElement?.classList.toggle('starred', isStarred);

            const isPinned = (typeof key === 'string' && this.pinnedIndexes?.has(key))
                || (indexesStable && (this.pinnedIndexes?.has(key) || this.pinnedIndexes?.has(index)));
            marker.pinned = !!isPinned;
            if (isPinned) pinned.add(marker.id);
            marker.dotElement?.classList.toggle('pinned', !!isPinned);
        });
        this.starred = starred;
        this.pinned = pinned;
    }

    _renderCapturedTimeline(entries) {
        this._apiTimelineMode = true;
        const previous = this.markerMap;
        const indexesStable = this.adapter.areTimelineIndexesStable?.() !== false;
        const changed = this._capturedIndexesStable !== indexesStable
            || entries.length !== this.markers.length || entries.some((entry, index) => {
                const marker = this.markers[index];
                return marker?.id !== entry.id || marker?.element !== entry.element || marker?.summary !== entry.summary;
            });
        this._capturedIndexesStable = indexesStable;
        if (!changed) {
            this._syncCapturedMarkerStates();
            this._recalcMarkerPositions();
            this.updateVirtualRangeAndRender();
            this.updateHistoryLoadingIndicator();
            return;
        }
        const previousCount = this.markers.length;
        this.markers = entries.map((entry, index) => {
            const key = this.adapter.extractIndexFromTurnId?.(entry.id);
            const old = previous.get(entry.id);
            const mounted = entry.element?.isConnected && this.adapter.isTimelineTargetReady?.(entry.element) !== false;
            const offsetTop = mounted ? this._getMessageContentTop(entry.element) : null;
            return {
                ...entry,
                apiBacked: true,
                offsetTop,
                offsetBottom: mounted ? offsetTop + this._getMessageHeight(entry.element) : null,
                visualN: entries.length > 1 ? index / (entries.length - 1) : 0,
                dotN: 0,
                dotElement: null,
                timeLabel: old?.timeLabel || null,
                starred: (typeof key === 'string' && this.starredIndexes.has(key))
                    || (indexesStable && (this.starredIndexes.has(key) || this.starredIndexes.has(index))),
                pinned: (typeof key === 'string' && this.pinnedIndexes?.has(key))
                    || (indexesStable && (this.pinnedIndexes?.has(key) || this.pinnedIndexes?.has(index))) || false
            };
        });
        this.markerMap = new Map(this.markers.map(marker => [marker.id, marker]));
        this.starred = new Set(this.markers.filter(marker => marker.starred).map(marker => marker.id));
        this.pinned = new Set(this.markers.filter(marker => marker.pinned).map(marker => marker.id));
        this._renderedNodeCount = this.markers.length;
        this._renderedNodeIds = new Set(this.markers.map(marker => marker.id));
        this.markersVersion++;
        this.visibleRange = { start: 0, end: -1 };
        this.zeroTurnsTimer = TimelineUtils.clearTimerSafe(this.zeroTurnsTimer);
        this.injectToggleButton();
        this.updateTimelineHeight();
        this.updateTimelineGeometry();
        if (!this.activeTurnId && this.markers.length > 0) {
            this.activeTurnId = this.markers[this.markers.length - 1].id;
        }
        this.computeActiveByScroll();
        this.syncTimelineTrackToMain();
        this.updateVirtualRangeAndRender();
        this.updateActiveDotUI();
        this.updateHistoryLoadingIndicator();
        this.updateIntersectionObserverTargets(entries.map(entry => entry.element).filter(Boolean));
        if (previousCount !== this.markers.length) {
            this.lastNodesChange = { count: this.markers.length, previousCount, timestamp: Date.now() };
            this._captureAutoBottomJumpCandidate?.(previousCount, this.markers.length);
            try {
                window.dispatchEvent(new CustomEvent('timeline:nodesChange', {
                    detail: { count: this.markers.length, previousCount, adapter: this.adapter }
                }));
            } catch {}
        }
        this.handleInitialNavigationOrRestore((nodeKey) => this._findMarkerByNodeKey(nodeKey)).catch(() => {});
    }

    navigateToStoredNode(key) {
        if (this.adapter.supportsDeferredNodeNavigation?.() !== true) return false;
        if (key === null || key === undefined || key === '' || (typeof key === 'number' && (!Number.isFinite(key) || key < 0))) return false;
        return this._startNodeNavigation(() => this._findMarkerByNodeKey(key), { waitForTarget: true });
    }

    recalculateAndRenderMarkers(preparedContext = null) {
        if (!this.isCurrentPage() || !this.conversationContainer || !this.ui.timelineBar || !this.scrollContainer) return;

        this.adapter.syncCapturedChatsData?.();
        this.updateHistoryLoadingIndicator();
        let userTurnElements = preparedContext?.userTurnElements || null;
        if (userTurnElements) {
            userTurnElements = this._routeRows.filter(this.adapter, Array.from(userTurnElements), this._rowRoute).filter(el =>
                el === this.conversationContainer || this.conversationContainer.contains(el)
            );
        } else {
            userTurnElements = this._collectUserTurnElements({
                scope: this.conversationContainer,
                reason: 'marker-recalculation'
            }).userTurnElements;
        }
        this._rememberTimelineRows(userTurnElements);
        this.adapter.updateTimelineTranscript?.(userTurnElements);
        const capturedEntries = this.adapter.getCapturedTimelineEntries?.(Array.from(userTurnElements), this.conversationContainer);
        if (capturedEntries?.length) {
            this._renderCapturedTimeline(capturedEntries);
            window.questionListPopup?.onMarkersRebuilt?.();
            return;
        }
        this._apiTimelineMode = false;
        
        // Reset visible window to avoid cleaning with stale indices after rebuild
        this.visibleRange = { start: 0, end: -1 };
        // If the conversation is transiently empty (branch switching), don't wipe UI immediately
        if (userTurnElements.length === 0) {
            if (!this.zeroTurnsTimer) {
                this.zeroTurnsTimer = setTimeout(() => {
                    this.zeroTurnsTimer = null;
                    this.recalculateAndRenderMarkers();
                }, TIMELINE_CONFIG.ZERO_TURNS_TIMER);
            }
            return;
        }
        this.zeroTurnsTimer = TimelineUtils.clearTimerSafe(this.zeroTurnsTimer);
        
        // ✅ 确定有节点要渲染，注入收起/展开切换按钮（首次调用时创建，后续调用直接跳过）
        this.injectToggleButton();

        /**
         * ✅ 性能优化：只在节点真正变化时重新计算位置
         * 
         * 背景：
         * MutationObserver 会在各种 DOM 变化时触发，包括：
         * - 图片加载完成（样式变化）
         * - 代码高亮渲染（内容样式化）
         * - 公式渲染（LaTeX/KaTeX）
         * - 动画效果
         * 
         * 这些变化不会影响对话节点的数量和顺序，但会触发不必要的位置重新计算。
         * 
         * 优化策略：
         * 通过比对节点 ID 集合，只在节点真正增加/删除时才重新计算。
         * 这样可以减少 80%+ 的不必要计算，提升性能和稳定性。
         */
        
        // 生成当前节点的 ID 集合
        const currentNodeIds = new Set();
        userTurnElements.forEach((el, index) => {
            const id = this.adapter.generateTurnId(el, index);
            currentNodeIds.add(id);
        });
        
        // 判断节点是否变化：数量变化 或 ID 集合变化 或 DOM 引用失效
        const nodeCountChanged = userTurnElements.length !== this._renderedNodeCount;
        const nodeIdsChanged = currentNodeIds.size !== this._renderedNodeIds.size || 
                               ![...currentNodeIds].every(id => this._renderedNodeIds.has(id));
        // ✅ 新增：检查是否有 DOM 引用失效（处理虚拟滚动导致的 DOM 回收）
        const hasInvalidDom = this.markers.some(m => !m.element?.isConnected);
        const needsRecalculation = nodeCountChanged || nodeIdsChanged || hasInvalidDom;
        
        // 如果节点没有变化，只更新渲染，不重新计算位置
        if (!needsRecalculation && this.markers.length > 0) {
            if (this.adapter.observesTimelineMarkerText?.()) {
                this.refreshMarkerSummaries();
            } else {
                this.refreshPlaceholderSummaries({ force: true });
            }
            // 只更新视图和同步状态（不涉及位置计算）
            this.syncTimelineTrackToMain();
            this.updateVirtualRangeAndRender();
            this.updateActiveDotUI();
            this.scheduleScrollSync();
            return;
        }
        
        // ✅ 节点数量变化时，对外派发事件
        let pendingNodesChange = null;
        if (nodeCountChanged) {
            // 使用 lastNodesChange.count 获取上一次的节点数（不受 resize 重置影响）
            const previousCount = this.lastNodesChange?.count ?? 0;
            const currentCount = userTurnElements.length;
            
            // ✅ 检查数据是否真的变化了（避免重复 emit 相同数据）
            const lastChange = this.lastNodesChange;
            const shouldEmit = !(lastChange && lastChange.count === currentCount && lastChange.previousCount === previousCount);
            
            if (shouldEmit) {
                // ✅ 存储变更记录，外部可通过 window.timelineManager.lastNodesChange 获取
                this.lastNodesChange = {
                    count: currentCount,
                    previousCount: previousCount,
                    timestamp: Date.now()
                };
                
                pendingNodesChange = { previousCount, currentCount };
                this._captureAutoBottomJumpCandidate(previousCount, currentCount);
            }
        }
        
        // 更新跟踪状态
        this._renderedNodeCount = userTurnElements.length;
        this._renderedNodeIds = currentNodeIds;
        
        // 节点发生变化，清除旧的 dots，准备重新计算和渲染
        (this.ui.trackContent || this.ui.timelineBar).querySelectorAll('.ait-timeline-dot').forEach(n => n.remove());
        
        /**
         * ✅ 计算元素相对于容器顶部的距离（使用 offsetTop）
         * 
         * 为什么使用 offsetTop 而不是 getBoundingClientRect？
         * - getBoundingClientRect().top 是相对于视口的，会随滚动变化
         * - offsetTop 是相对于 offsetParent 的，不受滚动影响，更稳定
         * 
         * 算法说明：
         * 1. 从元素开始，向上遍历到 container
         * 2. 累加每一层的 offsetTop
         * 3. 如果 offsetParent 跳出了 container（如 position:fixed），使用后备方案
         * 
         * @param {HTMLElement} element - 目标元素
         * @param {HTMLElement} container - 容器元素
         * @returns {number} 元素距离容器顶部的像素距离
         */
        /**
         * ✅ 使用 getBoundingClientRect 计算元素相对于容器内容区域顶部的距离
         * 
         * 公式：elemRect.top - contRect.top + container.scrollTop
         * 
         * 解释：
         * - elemRect.top - contRect.top = 元素相对于容器可见区域顶部的距离
         * - + scrollTop = 加上已滚动的距离
         * - 结果 = 元素相对于容器内容区域顶部的绝对距离
         */
        const getOffsetTop = element => this._getMessageContentTop(element);
        
        /**
         * ✅ 新设计：基于滚动进度的 n 值计算
         * 
         * 核心思想：
         * - 节点N 的 n 值 = 节点(N+1) 顶部位置 / maxScrollTop
         * - 最后一个节点的 n 值 = 1
         * - 激活判断：找第一个 n > scrollProgress 的节点
         * 
         * 这样 n 值代表"当滚动进度超过这个值时，应该激活下一个节点"
         * 即 n 是当前节点的"有效范围上限"
         * 
         * 示例：
         * ┌─────────────────────────┐
         * │ 节点1 (n=0.4)           │ ← n 值来自节点2的位置
         * │ 节点2 (n=0.7)           │ ← n 值来自节点3的位置  
         * │ 节点3 (n=1.0)           │ ← 最后一个，固定为1
         * └─────────────────────────┘
         * 
         * 当 scrollProgress = 0.5 时，第一个 n > 0.5 的是节点2，激活节点2
         */
        
        // ✅ 获取"干净"的滚动区域尺寸（不包含我们添加的 padding）
        const { scrollHeight, clientHeight, maxScrollTop: cleanMaxScrollTop } = this._getCleanScrollMetrics();
        
        // 缓存用于后续计算
        this.maxScrollTop = cleanMaxScrollTop > 0 ? cleanMaxScrollTop : 1;
        
        // ✅ 统一使用 scrollContainer 计算所有位置
        const nodeOffsets = Array.from(userTurnElements).map(el => getOffsetTop(el, this.scrollContainer));
        
        // 用于时间轴圆点定位（也使用 scrollContainer，保持一致）
        const firstOffsetTop = nodeOffsets[0];
        const lastOffsetTop = nodeOffsets[nodeOffsets.length - 1];
        let contentSpan = lastOffsetTop - firstOffsetTop;
        if (userTurnElements.length < 2 || contentSpan <= 0) {
            contentSpan = 1;
        }
        this.firstUserTurnOffset = firstOffsetTop;
        this.contentSpanPx = contentSpan;
        
        // Build markers with normalized position along conversation
        this.markerMap.clear();
        
        this.markers = Array.from(userTurnElements).map((el, index, arr) => {
            /**
             * ✅ 节点位置信息：
             * 
             * - offsetTop: 节点顶部距离滚动区域顶部的距离（像素）
             * - offsetBottom: 节点结束位置 = offsetTop + 节点高度（像素）
             * - visualN: 用于时间轴圆点定位（0~1）
             * 
             * 激活逻辑：直接使用 offsetTop，找最后一个 (offsetTop - 提前量) <= scrollTop 的节点
             * 注意：需要配合底部空白元素使用，确保所有节点都能被滚动激活
             */
            
            // 节点顶部距离滚动区域的距离（像素）
            const offsetTop = nodeOffsets[index];
            
            // offsetBottom: 节点结束位置 = offsetTop + 节点高度（像素）
            const nodeHeight = this._getMessageHeight(el);
            const offsetBottom = offsetTop + nodeHeight;
            
            // visualN: 用于时间轴圆点定位（0~1，保留6位小数）
            const offsetFromStart = offsetTop - firstOffsetTop;
            let visualN = offsetFromStart / contentSpan;
            visualN = Math.round(Math.max(0, Math.min(1, visualN)) * 1000000) / 1000000;
            
            const id = this.adapter.generateTurnId(el, index);
            
            const m = {
                id: id,
                element: el,
                summary: this.adapter.extractText(el),
                offsetTop,      // 节点顶部距离（像素）- 用于激活判断
                offsetBottom,   // 节点结束位置（像素）
                visualN,        // 原始位置比例（0~1）
                dotN: visualN,  // 圆点定位值（0~1，经过 minGap 调整，用于视觉渲染）
                dotElement: null,
                timeLabel: null,
                starred: false,
                pinned: false,
            };
            this.markerMap.set(m.id, m);
            return m;
        });
        
        // ✅ 应用收藏状态：根据 starredIndexes 设置 starred 和填充 this.starred
        // 支持 nodeId（字符串）和 index（数字），并有 fallback 逻辑
        this.starredIndexes.forEach(nodeKey => {
            let marker = null;
            
            // 1. 先尝试用 adapter 的 findMarkerByStoredIndex（支持 nodeId 和 fallback）
            if (this.adapter.findMarkerByStoredIndex) {
                marker = this.adapter.findMarkerByStoredIndex(nodeKey, this.markers, this.markerMap);
            } else {
                // 默认逻辑：尝试用 generateTurnIdFromIndex 构建 turnId
                if (this.adapter.generateTurnIdFromIndex) {
                    const turnId = this.adapter.generateTurnIdFromIndex(nodeKey);
                    marker = this.markerMap.get(turnId);
                }
                // Fallback：如果是数字，用数组索引
                if (!marker && typeof nodeKey === 'number' && nodeKey >= 0 && nodeKey < this.markers.length) {
                    marker = this.markers[nodeKey];
                }
            }
            
            if (marker && marker.id) {
                marker.starred = true;
                this.starred.add(marker.id);
            }
        });
        
        // ✅ 应用标记状态：根据 pinnedIndexes 设置 pinned 和填充 this.pinned
        // 与收藏状态相同的逻辑
        this.pinnedIndexes.forEach(nodeKey => {
            let marker = null;
            
            if (this.adapter.findMarkerByStoredIndex) {
                marker = this.adapter.findMarkerByStoredIndex(nodeKey, this.markers, this.markerMap);
            } else {
                if (this.adapter.generateTurnIdFromIndex) {
                    const turnId = this.adapter.generateTurnIdFromIndex(nodeKey);
                    marker = this.markerMap.get(turnId);
                }
                if (!marker && typeof nodeKey === 'number' && nodeKey >= 0 && nodeKey < this.markers.length) {
                    marker = this.markers[nodeKey];
                }
            }
            
            if (marker && marker.id) {
                marker.pinned = true;
                this.pinned.add(marker.id);
            }
        });
        
        // Bump version after markers are rebuilt to invalidate concurrent passes
        this.markersVersion++;
        
        // ✅ 动态调整时间轴高度（根据节点数量）
        this.updateTimelineHeight();

        // Compute geometry and virtualize render
        this.updateTimelineGeometry();
        if (!this.activeTurnId && this.markers.length > 0) {
            this.activeTurnId = this.markers[this.markers.length - 1].id;
        }
        this.syncTimelineTrackToMain();
        this.updateVirtualRangeAndRender();
        // Ensure active class is applied after dots are created
        this.updateActiveDotUI();
        this.scheduleScrollSync();
        this.updateIntersectionObserverTargets();
        if (window.questionListPopup) window.questionListPopup.onMarkersRebuilt();
        
        // ✅ 对外派发节点数量变化事件
        if (pendingNodesChange) {
            const nodesChangeDetail = {
                count: pendingNodesChange.currentCount,           // 当前节点总数
                previousCount: pendingNodesChange.previousCount,  // 变化前节点数
                adapter: this.adapter                             // 传递 adapter 引用
            };
            try {
                window.dispatchEvent(new CustomEvent('timeline:nodesChange', {
                    detail: nodesChangeDetail
                }));
            } catch (e) {
                // 静默处理事件派发失败
            }
        }
        
        // ✅ 辅助函数：根据 nodeKey 查找 marker（支持 nodeId 和 index fallback）
        const findMarkerByNodeKey = (nodeKey) => {
            if (nodeKey === null || nodeKey === undefined) return null;
            if (this.adapter.findMarkerByStoredIndex) {
                return this.adapter.findMarkerByStoredIndex(nodeKey, this.markers, this.markerMap);
            }
            // 默认逻辑
            if (this.adapter.generateTurnIdFromIndex) {
                const turnId = this.adapter.generateTurnIdFromIndex(nodeKey);
                const marker = this.markerMap.get(turnId);
                if (marker) return marker;
            }
            // Fallback：数字索引
            if (typeof nodeKey === 'number' && nodeKey >= 0 && nodeKey < this.markers.length) {
                return this.markers[nodeKey];
            }
            return null;
        };
        
        this.handleInitialNavigationOrRestore(findMarkerByNodeKey).catch(() => {});

    }

    mutationTouchesUserTurns(mutations) {
        const elementNode = (typeof Node !== 'undefined' && Node.ELEMENT_NODE) || 1;
        const selectors = this.adapter.getTimelineStructureSelectors?.()
            || [this.adapter.getUserMessageSelector?.()].filter(Boolean);
        const selector = selectors.filter(Boolean).join(',');
        if (!selector) return false;

        const touchesTimelineStructure = (node) => {
            if (node?.nodeType !== elementNode) return false;
            try {
                return node.matches?.(selector) || Boolean(node.querySelector?.(selector));
            } catch {
                return false;
            }
        };

        const changed = mutations.some(mutation => {
            const target = mutation.target?.nodeType === elementNode
                ? mutation.target : mutation.target?.parentElement;
            // 角色标题可能先插入空节点，再补文本；流式正文文本仍直接忽略。
            const heading = target?.closest?.('h4.sr-only');
            if (heading && !heading.closest('form, nav, aside, pre, code, .markdown, [role="dialog"]')) return true;
            if (mutation.type === 'characterData') {
                // 提问正文可能晚于轮次空壳挂载，不能等滚动时才补上摘要。
                return !!target?.closest?.(this.adapter.getUserMessageSelector());
            }
            if (mutation.type === 'attributes') {
                if (mutation.attributeName === 'id') return !!target?.hasAttribute?.('data-message-role');
                if (mutation.attributeName === 'class') {
                    return target?.tagName === 'H4' && /(?:^|\s)sr-only(?:\s|$)/.test(mutation.oldValue || '');
                }
                if (mutation.attributeName === 'data-is-intersecting') {
                    // true/false 只是滚动状态；只有属性新增或移除才表示结构准备就绪状态变化。
                    return mutation.oldValue === null
                        || !mutation.target?.hasAttribute?.('data-is-intersecting');
                }
                return true;
            }
            if (mutation.type !== 'childList') return false;
            if (target?.closest?.(this.adapter.getUserMessageSelector())
                && !target.closest('button, nav, [data-ait-time], .ait-time-label')) {
                return true; // 首次插入文本节点、附件或正文子树，也会改变提问摘要。
            }
            if (Array.from(target?.children || []).some(child => child.matches?.('h4.sr-only'))) {
                return true; // 标题先出现、正文随后挂载。
            }

            const nodes = [
                ...Array.from(mutation.addedNodes || []),
                ...Array.from(mutation.removedNodes || [])
            ];
            // 虚拟化窗口切换会增删带 data-turn 的子树；普通 token、代码块、
            // 按钮等变化不触碰这些稳定结构，避免生成回复时反复全量扫描。
            return nodes.some(touchesTimelineStructure);
        });

        if (changed) {
            this.adapter.invalidateTimelineNodes?.('structure-mutation');
        }
        return changed;
    }

    observeConversationMutations() {
        if (!this.mutationObserver || !this.conversationContainer) return;
        const options = {
            ...this.adapter.getTimelineStructureObserverOptions?.(),
            childList: true,
            subtree: true
        };
        if (this.adapter.observesTimelineMarkerText?.() === true) {
            options.characterData = true;
        }
        this._timelineStructureAttributeFilter = Array.from(new Set(
            (this.adapter.getTimelineStructureAttributeFilter?.() || []).filter(Boolean)
        ));
        if (this._timelineStructureAttributeFilter.length > 0) {
            options.attributes = true;
            options.attributeOldValue = true;
            options.attributeFilter = this._timelineStructureAttributeFilter;
        }
        // 新提问可能挂在旧消息共同祖先之外；监听平台的稳定外层，但仍在消息容器内计算位置。
        const root = this.adapter.getTimelineStructureObserverRoot?.(this.conversationContainer)
            || this.conversationContainer;
        this.mutationObserver.observe(root, options);
    }

    setupObservers() {
        this.mutationObserver = new MutationObserver((mutations) => {
            /**
             * 只在用户消息节点增删时重建时间轴。
             * ChatGPT 长对话会频繁更新按钮、代码块、流式回答等 DOM，
             * 这些变化不改变用户提问节点，跳过可避免整页扫描和布局读取。
             */
            if (!this.mutationTouchesUserTurns(mutations)) return;
            
            // ✅ 注意：padding 恢复逻辑已移至 scheduleScrollSync()
            // 当用户滚动时恢复 padding，而不是用定时器猜测 AI 回答是否结束
            
            if (!this.conversationContainer?.isConnected || mutations.some(mutation =>
                mutation.target && !this.conversationContainer.contains(mutation.target))) {
                try { this.ensureContainersUpToDate(); } catch {}
            }
            this.debouncedRecalculateAndRender();
        });
        this.observeConversationMutations();
        // Resize: update long-canvas geometry and virtualization
        // ⚠️ 注意：这里只监听时间轴自身大小变化，不需要重新计算节点位置
        // 因为时间轴大小变化不影响对话区域节点的 offsetTop
        this.resizeObserver = new ResizeObserver(() => {
            this.updateTimelineGeometry();
            this.syncTimelineTrackToMain();
            this.updateVirtualRangeAndRender();
        });
        if (this.ui.timelineBar) {
            this.resizeObserver.observe(this.ui.timelineBar);
        }

        this.intersectionObserver = new IntersectionObserver(entries => {
            // Maintain which user turns are currently visible
            entries.forEach(entry => {
                const target = entry.target;
                if (entry.isIntersecting) {
                    this.visibleUserTurns.add(target);
                } else {
                    this.visibleUserTurns.delete(target);
                }
            });

            // Defer active state decision to scroll-based computation
            this.scheduleScrollSync();
        }, { 
            root: this.scrollContainer,
            threshold: 0.1,
            rootMargin: "-40% 0px -59% 0px"
        });

        this.updateIntersectionObserverTargets();
        
        // ✅ 设置 DOM 检查监听（隐藏状态 + 冲突插件检测）
        this.setupDomCheckObserver();
    }

    /**
     * ✅ 设置 DOM 检查监听器（合并：隐藏状态 + 冲突插件检测）
     * 
     * 功能1：监听 DOM 变化，调用 adapter 的检测方法判断是否应该隐藏时间轴
     * 功能2：检测并隐藏冲突的第三方时间轴插件元素
     * 
     * 使用 DOMObserverManager 统一管理，减少订阅数量
     */
    setupDomCheckObserver() {
        // 已知的冲突时间轴选择器（包括其他插件和平台自带的时间轴）
        const conflictingSelectors = Array.from(new Set([
            '.gemini-timeline-bar',      // Gemini 时间轴插件
            '.chatgpt-timeline-bar',     // ChatGPT 时间轴插件
            '[style*="--scroll-nav-page-padding"]', // DeepSeek 原生滚动导航时间轴
            ...(this.adapter.getConflictingTimelineSelectors?.() || []),
        ].filter(Boolean)));
        
        // 检查并更新时间轴可见性
        const checkAndUpdateTimelineVisibility = () => {
            const shouldHide = this.adapter.shouldHideTimeline();
            if (this.ui.wrapper) {
                this.ui.wrapper.style.display = shouldHide ? 'none' : 'flex';
            }
            // ✅ 切换按钮跟随时间轴显示/隐藏
            if (this.ui.toggleBtn) {
                this.ui.toggleBtn.style.display = shouldHide ? 'none' : 'flex';
            }
            // ChatGPT 原生 Prompt 目录可能晚于扩展挂载；出现或移除时重新计算右侧避让。
            this.updateTimelineHeight();
        };
        
        // 立即执行一次检查
        checkAndUpdateTimelineVisibility();
        this.hideConflictingElements(conflictingSelectors);
        
        this.setupFastTimelineVisibilityObserver(checkAndUpdateTimelineVisibility);
    }

    setupFastTimelineVisibilityObserver(checkAndUpdateTimelineVisibility) {
        const selectors = this.adapter.getTimelineVisibilitySelectors?.() || [];
        if (!selectors.length || !document.body) return;

        const selector = selectors.join(',');
        const attributeSelectors = this.adapter.getTimelineVisibilityAttributeSelectors?.() || [];
        const attributeSelector = attributeSelectors.join(',');
        const scheduleCheck = () => {
            if (this._timelineVisibilityTimer) {
                clearTimeout(this._timelineVisibilityTimer);
            }
            this._timelineVisibilityTimer = setTimeout(() => {
                this._timelineVisibilityTimer = null;
                checkAndUpdateTimelineVisibility();
            }, 50);
        };

        const matchesTarget = node => {
            if (node?.nodeType !== Node.ELEMENT_NODE) return false;
            return node.matches?.(selector) || node.querySelector?.(selector);
        };

        const observeTargets = () => {
            if (!attributeSelector) return;

            TimelineUtils.disconnectObserverSafe(this._timelineVisibilityTargetObserver);
            this._timelineVisibilityTargetObserver = new MutationObserver(scheduleCheck);
            this._timelineVisibilityObservedTargets.clear();

            document.querySelectorAll(attributeSelector).forEach(target => {
                this._timelineVisibilityObservedTargets.add(target);
                try {
                    this._timelineVisibilityTargetObserver.observe(target, {
                        attributes: true,
                        attributeFilter: ['class', 'style', 'hidden', 'aria-hidden']
                    });
                } catch {}
            });
        };

        observeTargets();

        this._timelineVisibilityFastObserver = new MutationObserver(mutations => {
            const hasRelevantChange = mutations.some(mutation =>
                Array.from(mutation.addedNodes).some(matchesTarget) ||
                Array.from(mutation.removedNodes).some(matchesTarget)
            );
            if (!hasRelevantChange) return;

            observeTargets();
            scheduleCheck();
        });

        try {
            this._timelineVisibilityFastObserver.observe(document.body, {
                childList: true,
                subtree: true
            });
        } catch {}
    }

    /**
     * ✅ 隐藏冲突的时间轴元素
     * @param {string[]} selectors - 需要隐藏的元素选择器数组
     */
    hideConflictingElements(selectors) {
        selectors.forEach(selector => {
            const elements = document.querySelectorAll(selector);
            elements.forEach(el => {
                // 只处理尚未隐藏的元素，避免重复操作
                if (el.style.display !== 'none') {
                    el.style.display = 'none';
                }
            });
        });
    }

    /**
     * ✅ 启动健康检查，定期检测容器是否有效
     * 处理 SPA 页面 DOM 整体替换的情况
     */
    startHealthCheck() {
        if (this.healthCheckInterval) clearInterval(this.healthCheckInterval);
        
        this.healthCheckInterval = setInterval(() => {
            // 检查容器是否仍然连接在文档中
            const isContainerValid = this.conversationContainer?.isConnected
                && this.adapter.isConversationContainerCurrent?.(this.conversationContainer) !== false;
            
            if (!isContainerValid) {
                // 容器失效，尝试更新
                this.ensureContainersUpToDate();
            }
        }, 5000); // 每 5 秒检查一次
    }

    // Ensure our conversation/scroll containers are still current after DOM replacements
    ensureContainersUpToDate() {
        const prepared = this._collectUserTurnElements({
            scope: document,
            forcePrepare: true,
            reason: 'container-health-check'
        });
        const first = prepared.userTurnElements[0] || null;
        if (!first) return;
        
        const newConv = this.adapter.findConversationContainer(first, {
            messageSelector: prepared.selector,
            userTurnElements: prepared.userTurnElements
        });
        // ✅ 增强判断：如果新容器存在且 (新容器不等于旧容器 OR 旧容器已经断开连接)
        if (newConv && (newConv !== this.conversationContainer || !this.conversationContainer?.isConnected)) {
            // Rebind observers and listeners to the new conversation root
            this.rebindConversationContainer(newConv);
        }
    }

    rebindConversationContainer(newConv) {
        const previousScroll = this.scrollContainer;
        // Detach old listeners
        if (this.scrollContainer && this.onScroll) {
            try { this.scrollContainer.removeEventListener('scroll', this.onScroll); } catch {}
        }
        try { this.mutationObserver?.disconnect(); } catch {}
        try { this.intersectionObserver?.disconnect(); } catch {}
        this.cleanupScrollPadding(this.conversationContainer);

        this.conversationContainer = newConv;
        
        // ✅ 重置节点跟踪状态，因为切换了对话
        this._renderedNodeCount = 0;
        this._renderedNodeIds = new Set();
        
        // Find (or re-find) scroll container
        let parent = newConv;
        let newScroll = null;
        while (parent && parent !== document.body) {
            const style = window.getComputedStyle(parent);
            if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
                newScroll = parent; break;
            }
            parent = parent.parentElement;
        }
        if (!newScroll) newScroll = document.scrollingElement || document.documentElement || document.body;
        this.scrollContainer = newScroll;
        if (previousScroll !== newScroll) this.cancelScrollNavigation();
        // Reattach scroll listener
        this.onScroll = () => {
            this.scheduleScrollSync();
            this.scheduleScrollPositionSave();
        };
        this.scrollContainer.addEventListener('scroll', this.onScroll, { passive: true });

        // Recreate IntersectionObserver with new root
        this.intersectionObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                const target = entry.target;
                if (entry.isIntersecting) { this.visibleUserTurns.add(target); }
                else { this.visibleUserTurns.delete(target); }
            });
            this.scheduleScrollSync();
        }, { root: this.scrollContainer, threshold: 0, rootMargin: "0px" });
        this.updateIntersectionObserverTargets();

        // Re-observe mutations on the new conversation container
        this.observeConversationMutations();

        // Force a recalc right away to rebuild markers
        this.recalculateAndRenderMarkers();
    }

    cleanupScrollPadding(container = null) {
        const root = container || document;
        try {
            root.querySelectorAll?.('.ait-scroll-padding').forEach(el => el.remove());
        } catch {}
    }

    updateIntersectionObserverTargets(userTurnElements = null) {
        if (!this.intersectionObserver || !this.conversationContainer) return;
        this.intersectionObserver.disconnect();
        this.visibleUserTurns.clear();
        const userTurns = userTurnElements || this._collectUserTurnElements({
            scope: this.conversationContainer,
            reason: 'intersection-targets'
        }).userTurnElements;
        userTurns.forEach(el => this.intersectionObserver.observe(el));
    }

    setupEventListeners() {
        // 接口响应可能补齐历史文本和空壳角色；由适配器决定是否重新识别节点。
        this._unsubscribeCapturedChatsData = this.adapter.subscribeCapturedChatsDataUpdated?.((detail) => {
            if (this._destroyed) return;
            if (!detail?.conversationId || detail.conversationId !== this.conversationId) return;
            if (detail.historyLoadingChanged) {
                this.updateHistoryLoadingIndicator();
                return;
            }
            if (detail.rebuildMarkers) {
                this.adapter.invalidateTimelineNodes?.('captured-data');
            }
            if (this.adapter.getCapturedTimelineEntries || detail.rebuildMarkers) {
                this.recalculateAndRenderMarkers();
            } else {
                this.refreshPlaceholderSummaries({ force: true });
            }
        }) || null;

        // ✅ 长按标记功能：长按节点切换图钉
        let longPressTimer = null;
        let longPressTarget = null;
        let longPressStartPos = null;
        let longPressTriggered = false; // 标记长按是否已触发，用于阻止点击事件
        
        this.onTimelineBarClick = (e) => {
            // ✅ 如果刚刚触发了长按，阻止点击事件（避免长按后又滚动）
            if (longPressTriggered) {
                longPressTriggered = false;
                return;
            }
            
            const dot = e.target.closest('.ait-timeline-dot');
            if (dot) {
                const targetId = dot.dataset.targetTurnId;
                const index = this.markers.findIndex(m => m.id === targetId);
                if (index >= 0) {
                    this.scrollToIndex(index);
                }
            }
        };
        this.ui.timelineBar.addEventListener('click', this.onTimelineBarClick);
        
        // ✅ 键盘导航：上下方向键切换节点
        this.onKeyDown = (e) => {
            if (this.handleTemporaryPinShortcut(e)) return;
            // 只处理上下方向键
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            
            // ✅ 检查焦点元素，避免干扰可编辑元素和表单控件
            const activeElement = document.activeElement;
            if (activeElement) {
                // 检查是否为可编辑元素或表单控件
                // 按常见程度排序，优化短路求值性能
                const isEditableElement = 
                    activeElement.isContentEditable ||        // 最常见：ChatGPT/富文本编辑器
                    activeElement.tagName === 'INPUT' ||      // 常见：普通输入框
                    activeElement.tagName === 'TEXTAREA' ||   // 常见：多行文本
                    activeElement.tagName === 'SELECT' ||     // 常见：下拉框
                    activeElement.tagName === 'IFRAME' ||     // 特殊：iframe 内可能有输入框
                    activeElement.contentEditable === 'true'; // 冗余检查，增加兼容性
                
                // 如果焦点在可编辑元素上，不拦截，让原生行为生效
                if (isEditableElement) return;
            }
            
            // ✅ 检查功能是否启用
            if (!this.arrowKeysNavigationEnabled) {
                return; // 功能关闭，不处理
            }
            
            // ✅ 检查当前平台是否启用
            if (!this.isPlatformEnabled()) {
                return; // 当前平台被禁用，不处理
            }
            
            // 阻止默认滚动行为
            e.preventDefault();
            
            // 如果没有节点，不处理
            if (this.markers.length === 0) return;
            
            // ✅ 优化：只查找一次索引，避免重复遍历
            let currentIndex = -1;
            if (this.activeTurnId) {
                currentIndex = this.markers.findIndex(m => m.id === this.activeTurnId);
            }
            
            // 如果没有激活节点，或激活节点已失效（索引为-1），提供智能默认行为
            if (currentIndex === -1) {
                // 没有激活节点或激活节点失效（DOM 替换后可能发生）
                // 根据按键方向选择合适的默认节点
                const defaultIndex = e.key === 'ArrowUp' ? this.markers.length - 1 : 0;
                this.scrollToIndex(defaultIndex);
                return;
            }
            
            // 此时 currentIndex 一定是有效的（>= 0），直接计算目标索引
            let targetIndex;
            if (e.key === 'ArrowUp') {
                // 上键：跳转到上一个节点（索引减小）
                targetIndex = currentIndex - 1;
                // 边界检查：已经在第一个节点，保持不动
                if (targetIndex < 0) return;
            } else {
                // 下键：跳转到下一个节点（索引增加）
                targetIndex = currentIndex + 1;
                // 边界检查：已经在最后一个节点，保持不动
                if (targetIndex >= this.markers.length) return;
            }
            
            // 获取目标节点并跳转
            this.scrollToIndex(targetIndex);
        };
        document.addEventListener('keydown', this.onKeyDown);
        
        // ✅ 保存为实例方法以便在 destroy 中清理
        this.startLongPress = (e) => {
            if (this.getTimelineFeatures()?.timeline_tooltipActions !== true) return;

            const dot = e.target.closest('.ait-timeline-dot');
            if (!dot) return;
            
            longPressTarget = dot;
            longPressTriggered = false; // 重置标志
            
            // 记录起始位置
            const pos = e.type.startsWith('touch') ? e.touches[0] : e;
            longPressStartPos = { x: pos.clientX, y: pos.clientY };
            
            longPressTimer = setTimeout(async () => {
                const targetId = dot.dataset.targetTurnId;
                if (targetId) {
                    // ✅ 标记长按已触发
                    longPressTriggered = true;
                    
                    // ✅ 触觉反馈（如果支持）
                    if (navigator.vibrate) {
                        navigator.vibrate(50); // 震动 50ms
                    }
                    
                    // ✅ 切换图钉状态
                    await this.togglePin(targetId);
                }
                longPressTimer = null;
            }, 500); // 500ms 触发长按
        };
        
        this.checkLongPressMove = (e) => {
            if (!longPressTimer || !longPressStartPos) return;
            
            // 如果移动超过5px，取消长按
            const pos = e.type.startsWith('touch') ? e.touches[0] : e;
            const dx = pos.clientX - longPressStartPos.x;
            const dy = pos.clientY - longPressStartPos.y;
            const distance = Math.sqrt(dx * dx + dy * dy);
            
            if (distance > 5) {
                this.cancelLongPress();
            }
        };
        
        this.cancelLongPress = () => {
            if (longPressTimer) {
                clearTimeout(longPressTimer);
                longPressTimer = null;
            }
            longPressTarget = null;
            longPressStartPos = null;
        };
        
        this.ui.timelineBar.addEventListener('mousedown', this.startLongPress);
        this.ui.timelineBar.addEventListener('touchstart', this.startLongPress, { passive: true });
        this.ui.timelineBar.addEventListener('mousemove', this.checkLongPressMove);
        this.ui.timelineBar.addEventListener('touchmove', this.checkLongPressMove, { passive: true });
        this.ui.timelineBar.addEventListener('mouseup', this.cancelLongPress);
        this.ui.timelineBar.addEventListener('mouseleave', this.cancelLongPress);
        this.ui.timelineBar.addEventListener('touchend', this.cancelLongPress);
        this.ui.timelineBar.addEventListener('touchcancel', this.cancelLongPress);
        
        // Listen to container scroll to keep marker active state and reopen position in sync
        this.onScroll = () => {
            this.scheduleScrollSync();
            this.scheduleScrollPositionSave();
        };
        this.scrollContainer.addEventListener('scroll', this.onScroll, { passive: true });

        this.setupAutoBottomJumpTracking();

        this.onPageHide = () => {
            this.flushScrollPositionSave();
        };
        this.onBeforeUnload = () => {
            this.flushScrollPositionSave();
        };
        this.onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                this.flushScrollPositionSave();
            }
        };
        window.addEventListener('pagehide', this.onPageHide);
        window.addEventListener('beforeunload', this.onBeforeUnload);
        document.addEventListener('visibilitychange', this.onVisibilityChange);

        // Tooltip interactions (delegated)
        this.onTimelineBarOver = (e) => {
            const line = e.target.closest?.('.ait-timeline-dot, .timeline-pin-marker-current');
            if (line) this.setTimelineHoverCascade(line);

            const dot = e.target.closest('.ait-timeline-dot');
            if (dot) this.showTooltipForDot(dot);
        };
        
        // ✅ 需求2：修改逻辑 - 只在鼠标不是移到 tooltip 时才隐藏
        this.onTimelineBarOut = (e) => {
            const fromLine = e.target.closest?.('.ait-timeline-dot, .timeline-pin-marker-current');
            const toLine = e.relatedTarget?.closest?.('.ait-timeline-dot, .timeline-pin-marker-current');
            if (fromLine && toLine) {
                this.setTimelineHoverCascade(toLine);
            } else if (fromLine) {
                this.clearTimelineHoverCascade();
            }

            const fromDot = e.target.closest('.ait-timeline-dot');
            const toDot = e.relatedTarget?.closest?.('.ait-timeline-dot');
            const toTooltip = e.relatedTarget?.closest?.('.timeline-tooltip');
            
            // 如果从圆点移出，且不是移到另一个圆点或 tooltip，才隐藏
            if (fromDot && !toDot && !toTooltip) {
                this.hideTooltip();
            }
        };
        
        this.onTimelineBarFocusIn = (e) => {
            const line = e.target.closest?.('.ait-timeline-dot, .timeline-pin-marker-current');
            if (line) this.setTimelineHoverCascade(line);

            const dot = e.target.closest('.ait-timeline-dot');
            if (dot) this.showTooltipForDot(dot);
        };
        this.onTimelineBarFocusOut = (e) => {
            const toLine = e.relatedTarget?.closest?.('.ait-timeline-dot, .timeline-pin-marker-current');
            if (toLine) {
                this.setTimelineHoverCascade(toLine);
            } else {
                this.clearTimelineHoverCascade();
            }

            const dot = e.target.closest('.ait-timeline-dot');
            if (dot) this.hideTooltip();
        };
        
        this.ui.timelineBar.addEventListener('mouseover', this.onTimelineBarOver);
        this.ui.timelineBar.addEventListener('mouseout', this.onTimelineBarOut);
        this.ui.timelineBar.addEventListener('focusin', this.onTimelineBarFocusIn);
        this.ui.timelineBar.addEventListener('focusout', this.onTimelineBarFocusOut);
        
        // ✅ 移除：tooltip hover 事件由 GlobalTooltipManager 内部管理

        /**
         * 窗口大小变化处理
         * 
         * 需要重新计算节点位置的原因：
         * 1. 窗口宽度变化 → 对话容器宽度变化
         * 2. 文字重新折行 → 元素高度变化
         * 3. 元素高度变化 → offsetTop 变化
         * 4. 如果不重新计算，节点位置会不准确
         * 
         * 性能考虑：
         * 使用 debouncedRecalculateAndRender 避免频繁计算
         */
        this.onWindowResize = () => {
            // ✅ GlobalTooltipManager 会处理 tooltip 在 resize 时的行为
            // ✅ 强制重新计算节点位置（包括 padding，由 isAIGenerating 实时控制）
            this._renderedNodeCount = 0;
            this._renderedNodeIds.clear();
            this.debouncedRecalculateAndRender();
        };
        window.addEventListener('resize', this.onWindowResize);
        /**
         * 视口缩放处理（VisualViewport API）
         * 
         * 触发场景：
         * - 用户通过手势或快捷键缩放页面（Ctrl + +/-）
         * - 移动设备上的双指缩放
         * 
         * 为什么需要重新计算：
         * 缩放会改变页面布局和元素尺寸，导致 offsetTop 变化
         */
        if (window.visualViewport) {
            this.onVisualViewportResize = () => {
                // ✅ 强制重新计算节点位置（包括 padding，由 isAIGenerating 实时控制）
                this._renderedNodeCount = 0;
                this._renderedNodeIds.clear();
                this.debouncedRecalculateAndRender();
            };
            try { window.visualViewport.addEventListener('resize', this.onVisualViewportResize); } catch {}
        }

        // Scroll wheel on the timeline controls the main scroll container (Linked mode)
        this.onTimelineWheel = (e) => {
            // Prevent page from attempting to scroll anything else
            try { e.preventDefault(); } catch {}
            const delta = e.deltaY || 0;
            this.scrollContainer.scrollTop += delta;
            // Keep markers in sync on next frame
            this.scheduleScrollSync();
        };
        this.ui.timelineBar.addEventListener('wheel', this.onTimelineWheel, { passive: false });

        // Cross-tab/cross-site star sync via chrome.storage change event
        this.onStorage = async (changes, areaName) => {
            try {
                // ✅ 辅助函数：根据 nodeKey 查找 marker（支持 nodeId 和 index fallback）
                const findMarkerByNodeKey = (nodeKey) => {
                    if (this.adapter.findMarkerByStoredIndex) {
                        return this.adapter.findMarkerByStoredIndex(nodeKey, this.markers, this.markerMap);
                    }
                    // 默认逻辑
                    if (this.adapter.generateTurnIdFromIndex) {
                        const turnId = this.adapter.generateTurnIdFromIndex(nodeKey);
                        const marker = this.markerMap.get(turnId);
                        if (marker) return marker;
                    }
                    // Fallback：数字索引
                    if (typeof nodeKey === 'number' && nodeKey >= 0 && nodeKey < this.markers.length) {
                        return this.markers[nodeKey];
                    }
                    return null;
                };
                
                // ✅ 处理收藏数组变化
                if (changes.chatTimelineStars) {
                    // 重新加载收藏数据
                    await this.loadStars();

                    // 同步收藏状态到所有 marker
                    this.markers.forEach(marker => {
                        const nodeId = this.adapter.extractIndexFromTurnId?.(marker.id);
                        const nodeKey = (nodeId !== null && nodeId !== undefined) 
                            ? nodeId 
                            : this.markers.indexOf(marker);
                        
                        const isStarred = this.starredIndexes.has(nodeKey);
                        
                        if (isStarred) {
                            this.starred.add(marker.id);
                            marker.starred = true;
                        } else {
                            this.starred.delete(marker.id);
                            marker.starred = false;
                        }
                        
                        // 更新圆点样式
                        if (marker.dotElement) {
                            try { 
                                marker.dotElement.classList.toggle('starred', isStarred);
                                this._updateTooltipStarIfVisible(marker.dotElement, marker.id);
                            } catch {}
                        }
                    });
                }
                
                // Pin 现在是本页临时状态，忽略旧版持久 Pin storage 的变化。
                
                // ✅ 监听箭头键导航功能状态变化
                if (changes.arrowKeysNavigationEnabled) {
                    this.arrowKeysNavigationEnabled = changes.arrowKeysNavigationEnabled.newValue !== false;
                }

                // ✅ 监听平台设置变化
                if (changes.timelinePlatformSettings) {
                    this.platformSettings = changes.timelinePlatformSettings.newValue || {};
                }

                if (this.autoSendImageUploadsAvailable && changes._aitAutoSendImageUploadsEnabled) {
                    this.autoSendImageUploadsEnabled = changes._aitAutoSendImageUploadsEnabled.newValue === true;
                    if (!this.autoSendImageUploadsEnabled) {
                        this.clearAutoSendImageUploadPending();
                    }
                    this.updateAutoSendImageUploadToggleState();
                }

                // ✅ 监听时间轴激活节点颜色变化
                if (changes.timelineActiveColorByPlatform) {
                    this.timelineActiveColorByPlatform = changes.timelineActiveColorByPlatform.newValue || {};
                    this.applyTimelineActiveColor();
                }
                
                // 更新收藏按钮显示状态
                this.updateStarredBtnVisibility();
            } catch {}
        };
        try { StorageAdapter.addChangeListener(this.onStorage); } catch {}
        
        // ✅ 收藏按钮点击事件（打开 Panel Modal 并显示收藏 tab）
        // 使用事件委托（解决长时间停留后事件失效问题）
        window.eventDelegateManager.on('click', '.timeline-starred-btn', () => {
            if (window.panelModal) {
                window.panelModal.show('starred');
            }
        });
        
        // ✅ 临时 Pin 按钮点击事件：固定当前激活回答位置
        window.eventDelegateManager.on('click', '.ait-temp-pin-btn', () => {
            this.toggleCurrentTemporaryPin();
        });

        if (this.ui.autoSendImageUploadToggle) {
            this.onAutoSendImageUploadsToggleClick = () => {
                this.setAutoSendImageUploadsEnabled(!this.autoSendImageUploadsEnabled);
            };
            this.onAutoSendImageUploadsToggleMouseEnter = () => {
                window.globalTooltipManager?.show(
                    'auto-send-image-upload-toggle',
                    'button',
                    this.ui.autoSendImageUploadToggle,
                    '上传图片后自动发送',
                    { placement: 'left' }
                );
            };
            this.onAutoSendImageUploadsToggleMouseLeave = () => {
                window.globalTooltipManager?.hide();
            };

            this.ui.autoSendImageUploadToggle.addEventListener('click', this.onAutoSendImageUploadsToggleClick);
            this.ui.autoSendImageUploadToggle.addEventListener('mouseenter', this.onAutoSendImageUploadsToggleMouseEnter);
            this.ui.autoSendImageUploadToggle.addEventListener('mouseleave', this.onAutoSendImageUploadsToggleMouseLeave);
        }

        if (this.autoSendImageUploadsAvailable && this.adapter.getImageUploadInputSelector?.()) {
            this.onAutoSendImageUploadChange = (e) => {
                this.handleAutoSendImageUploadChange(e);
            };
            document.addEventListener('change', this.onAutoSendImageUploadChange, true);
        }

        if (this.autoSendImageUploadsAvailable) {
            this.onAutoSendImageUploadCandidate = (e) => {
                this.handleAutoSendImageUploadCandidateEvent(e);
            };
            document.addEventListener('paste', this.onAutoSendImageUploadCandidate, true);
            document.addEventListener('drop', this.onAutoSendImageUploadCandidate, true);
        }
        
        // ✅ 优化：监听主题变化，清空缓存
        this.setupThemeChangeListener();
        
        // ✅ 注册依赖 Timeline 的 Panel Modal tabs
        // PanelModal 已在脚本加载时自动初始化，这里只注册需要 timeline 的 tabs
        if (typeof registerTimelineTabs === 'function') {
            Promise.resolve(registerTimelineTabs(this)).catch(error => {
                console.error('[TimelineManager] Failed to register panel tabs:', error);
            });
        }

        // ✅ 挂载到 window 以便其他模块访问
        window.timelineManager = this;

        // ✅ 初始化时间记录器（解耦模块，确保 adapter 已就绪）
        if (typeof initChatTimeRecorder === 'function') {
            initChatTimeRecorder();
        }
    }

    async loadAutoSendImageUploadsState() {
        if (!this.autoSendImageUploadsAvailable) {
            this.autoSendImageUploadsEnabled = false;
            return;
        }
        try {
            const result = await chrome.storage.local.get('_aitAutoSendImageUploadsEnabled');
            this.autoSendImageUploadsEnabled = result._aitAutoSendImageUploadsEnabled === true;
        } catch (e) {
            this.autoSendImageUploadsEnabled = false;
        }
    }

    async setAutoSendImageUploadsEnabled(enabled) {
        this.autoSendImageUploadsEnabled = this.autoSendImageUploadsAvailable && enabled === true;
        if (!this.autoSendImageUploadsEnabled) {
            this.clearAutoSendImageUploadPending();
        }
        this.updateAutoSendImageUploadToggleState();

        try {
            if (typeof StorageAdapter !== 'undefined' && StorageAdapter?.set) {
                await StorageAdapter.set('_aitAutoSendImageUploadsEnabled', this.autoSendImageUploadsEnabled);
            } else {
                await chrome.storage.local.set({ _aitAutoSendImageUploadsEnabled: this.autoSendImageUploadsEnabled });
            }
        } catch (e) {
            // UI state stays in memory even if persistence fails.
        }
    }

    updateAutoSendImageUploadToggleState() {
        const toggle = this.ui?.autoSendImageUploadToggle;
        if (!toggle) return;
        const checked = this.autoSendImageUploadsEnabled === true;
        toggle.setAttribute('aria-checked', checked ? 'true' : 'false');
        toggle.classList.toggle('active', checked);
    }

    handleAutoSendImageUploadChange(e) {
        if (!this.autoSendImageUploadsAvailable || !this.autoSendImageUploadsEnabled || this._destroyed) return false;

        const input = e?.target;
        const selector = this.adapter.getImageUploadInputSelector?.();
        if (!input || !selector || !this.isAutoSendImageUploadInput(input, selector)) {
            return false;
        }

        if (!this.filesContainImage(input.files)) {
            return false;
        }

        this.queueAutoSendImageUpload();
        return true;
    }

    handleAutoSendImageUploadCandidateEvent(e) {
        if (!this.autoSendImageUploadsAvailable || !this.autoSendImageUploadsEnabled || this._destroyed) return false;

        const files = this.getImageUploadFilesFromEvent(e);
        if (!this.filesContainImage(files)) {
            return false;
        }

        this.queueAutoSendImageUpload();
        return true;
    }

    getImageUploadFilesFromEvent(e) {
        const source = e?.clipboardData || e?.dataTransfer;
        const directFiles = Array.from(source?.files || []);
        if (directFiles.length > 0) return directFiles;

        return Array.from(source?.items || [])
            .filter(item => item?.kind === 'file')
            .map(item => {
                try {
                    return item.getAsFile?.();
                } catch (error) {
                    return null;
                }
            })
            .filter(Boolean);
    }

    isAutoSendImageUploadInput(input, selector) {
        try {
            return input.matches?.(selector) === true;
        } catch (e) {
            return false;
        }
    }

    filesContainImage(files) {
        return Array.from(files || []).some(file => this.isImageFile(file));
    }

    isImageFile(file) {
        const type = String(file?.type || '').toLowerCase();
        if (type.startsWith('image/')) return true;

        const name = String(file?.name || '').toLowerCase();
        return /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|webp)$/.test(name);
    }

    queueAutoSendImageUpload() {
        this._pendingAutoSendImageUpload = {
            createdAt: Date.now(),
            wasReadyAtStart: this.isAutoSendImageUploadReady(),
        };
        this.scheduleAutoSendImageUploadCheck(this.AUTO_SEND_IMAGE_UPLOAD_INITIAL_DELAY);
    }

    scheduleAutoSendImageUploadCheck(delay = this.AUTO_SEND_IMAGE_UPLOAD_CHECK_DELAY) {
        this._autoSendImageUploadTimer = TimelineUtils.clearTimerSafe(this._autoSendImageUploadTimer);
        this._autoSendImageUploadTimer = setTimeout(() => {
            this._autoSendImageUploadTimer = null;
            this.tryAutoSendImageUpload();
        }, delay);
    }

    tryAutoSendImageUpload() {
        const pending = this._pendingAutoSendImageUpload;
        if (!pending || this._destroyed || !this.autoSendImageUploadsEnabled) {
            this.clearAutoSendImageUploadPending();
            return false;
        }

        if (Date.now() - pending.createdAt > this.AUTO_SEND_IMAGE_UPLOAD_TIMEOUT) {
            this.clearAutoSendImageUploadPending();
            return false;
        }

        const isReady = this.isAutoSendImageUploadReady();

        const hasAttachment = this.hasAutoSendImageUploadAttachment();
        const needsAttachmentEvidence = pending.wasReadyAtStart === true;

        if (!isReady || (needsAttachmentEvidence && !hasAttachment)) {
            this.scheduleAutoSendImageUploadCheck();
            return false;
        }

        if (typeof this.adapter.sendImageUploadMessage !== 'function') {
            this.clearAutoSendImageUploadPending();
            return false;
        }

        let sent = false;
        try {
            sent = this.adapter.sendImageUploadMessage() === true;
        } catch (e) {
            sent = false;
        }

        if (sent) {
            this.clearAutoSendImageUploadPending();
            return true;
        }

        this.scheduleAutoSendImageUploadCheck();
        return false;
    }

    isAutoSendImageUploadReady() {
        try {
            return this.adapter.isImageUploadReadyToSend?.() === true;
        } catch (e) {
            return false;
        }
    }

    hasAutoSendImageUploadAttachment() {
        if (typeof this.adapter.hasImageUploadAttachment !== 'function') {
            return true;
        }

        try {
            return this.adapter.hasImageUploadAttachment() === true;
        } catch (e) {
            return false;
        }
    }

    clearAutoSendImageUploadPending() {
        this._autoSendImageUploadTimer = TimelineUtils.clearTimerSafe(this._autoSendImageUploadTimer);
        this._pendingAutoSendImageUpload = null;
    }

    /**
     * ✅ 同步深色模式状态到 html 元素
     * 使用 data-timeline-theme 属性，避免与 detectDarkMode() 的检测冲突
     */
    syncDarkModeClass() {
        const isDarkMode = this.adapter.detectDarkMode?.() || false;
        const htmlElement = document.documentElement;

        if (isDarkMode) {
            htmlElement.setAttribute('data-timeline-theme', 'dark');
        } else {
            htmlElement.setAttribute('data-timeline-theme', 'light');
        }
    }

    /**
     * ✅ 优化：设置主题变化监听器
     * 当主题切换时，重新缓存 CSS 变量并清空截断缓存
     * 使用 DOMObserverManager 统一管理
     */
    setupThemeChangeListener() {
        // 使用 DOMObserverManager 监听主题变化
        if (window.DOMObserverManager) {
            this._unsubscribeTheme = window.DOMObserverManager.getInstance().subscribeTheme('timeline', () => {
                this.onThemeChange();
            });
        }

        // 监听系统主题变化（prefers-color-scheme）
        try {
            const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
            const mediaQueryHandler = () => {
                this.onThemeChange();
            };

            // 使用现代 API（如果支持）
            if (mediaQuery.addEventListener) {
                mediaQuery.addEventListener('change', mediaQueryHandler);
            } else {
                // 降级到旧 API
                mediaQuery.addListener(mediaQueryHandler);
            }

            // 保存引用以便在 destroy 时清理
            this.mediaQuery = mediaQuery;
            this.mediaQueryHandler = mediaQueryHandler;
        } catch (e) {
        }
    }

    /**
     * ✅ 优化：主题变化处理
     */
    onThemeChange() {
        // 延迟到下一帧，确保新主题的样式已应用
        requestAnimationFrame(() => {
            // ✅ 同步深色模式类
            this.syncDarkModeClass();
            this.applyTimelineBarBackground?.();

            // 重新缓存 CSS 变量
            this.cacheTooltipConfig();

            // 清空截断缓存（因为颜色/字体可能变化）
            this.truncateCache.clear();
        });
    }

    _getScrollTop() {
        if (!this.scrollContainer) return 0;
        if (this.scrollContainer === window) {
            return window.scrollY || document.documentElement?.scrollTop || document.body?.scrollTop || 0;
        }
        return this.scrollContainer.scrollTop || 0;
    }

    getScrollPositionStorageKey(url = location.href) {
        const urlWithoutProtocol = String(url || '').replace(/^https?:\/\//, '');
        return `chatTimelineScrollPosition:${urlWithoutProtocol}`;
    }

    getCurrentUrlWithoutProtocol() {
        return location.href.replace(/^https?:\/\//, '');
    }

    createScrollPositionSnapshot() {
        if (!this.scrollContainer) return false;

        const scrollTop = this._getScrollTop();
        if (!Number.isFinite(scrollTop)) return false;

        const urlWithoutProtocol = this.getCurrentUrlWithoutProtocol();
        return {
            key: this.getScrollPositionStorageKey(),
            value: {
                url: location.href,
                urlWithoutProtocol,
                scrollTop,
                anchor: this.captureScrollAnchor(scrollTop),
                timestamp: Date.now(),
            },
        };
    }

    requestScrollPositionSave() {
        if (typeof StorageAdapter === 'undefined' || typeof StorageAdapter.set !== 'function') return false;

        const snapshot = this.createScrollPositionSnapshot();
        if (!snapshot) return false;

        try {
            Promise.resolve(StorageAdapter.set(snapshot.key, snapshot.value)).catch(() => {});
            return true;
        } catch {
            return false;
        }
    }

    scheduleScrollPositionSave() {
        if (this.scrollPositionSaveTimer !== null) {
            try { clearTimeout(this.scrollPositionSaveTimer); } catch {}
        }

        this.scrollPositionSaveTimer = setTimeout(() => {
            this.scrollPositionSaveTimer = null;
            this.requestScrollPositionSave();
        }, this.SCROLL_POSITION_SAVE_DELAY);
    }

    flushScrollPositionSave() {
        if (this.scrollPositionSaveTimer !== null) {
            try { clearTimeout(this.scrollPositionSaveTimer); } catch {}
            this.scrollPositionSaveTimer = null;
        }

        return this.requestScrollPositionSave();
    }

    async saveScrollPosition() {
        if (typeof StorageAdapter === 'undefined' || typeof StorageAdapter.set !== 'function') return false;

        const snapshot = this.createScrollPositionSnapshot();
        if (!snapshot) return false;

        try {
            await StorageAdapter.set(snapshot.key, snapshot.value);
            return true;
        } catch {
            return false;
        }
    }

    async restoreSavedScrollPosition() {
        if (this._savedScrollPositionRestored) return false;
        if (!this.scrollContainer) return false;
        if (typeof StorageAdapter === 'undefined' || typeof StorageAdapter.get !== 'function') return false;

        this._savedScrollPositionRestored = true;
        const navigationVersion = this._scrollNavigationVersion;
        const scrollIntentAt = this._lastUserScrollIntentAt;
        const storageKey = this.getScrollPositionStorageKey();

        try {
            const saved = await StorageAdapter.get(storageKey);
            if (this._destroyed || navigationVersion !== this._scrollNavigationVersion
                || scrollIntentAt !== this._lastUserScrollIntentAt
                || storageKey !== this.getScrollPositionStorageKey()) return false;
            if (!saved || typeof saved !== 'object') return false;

            const scrollTop = Number(saved.scrollTop);
            if (!Number.isFinite(scrollTop)) return false;

            this.restoreScrollAnchor(saved.anchor, scrollTop);
            this.scheduleScrollSync?.();
            return true;
        } catch {
            return false;
        }
    }

    setScrollTop(scrollTop) {
        if (!this.scrollContainer || !Number.isFinite(scrollTop)) return false;
        this.cancelScrollNavigation();
        this._clearAutoBottomJumpTracking();

        if (this.scrollContainer === window) {
            try {
                window.scrollTo(0, scrollTop);
            } catch {}
        } else {
            this.scrollContainer.scrollTop = scrollTop;
        }
        return true;
    }

    async handleInitialNavigationOrRestore(findMarkerByNodeKey) {
        if (this._initialNavigationHandled) return false;
        this._initialNavigationHandled = true;

        const navigateToStoredNode = (nodeKey) => {
            if (nodeKey === null || nodeKey === undefined || nodeKey === '') return false;
            const marker = findMarkerByNodeKey?.(nodeKey);
            if (marker?.element && this._isNavigationTargetReady(marker.element)) {
                setTimeout(() => {
                    this.smoothScrollTo(marker.element);
                }, 500);
                return true;
            }
            if (this.adapter.supportsDeferredNodeNavigation?.() === true) {
                return this.navigateToStoredNode(nodeKey);
            }
            return false;
        };

        try {
            const nodeKey = await this.getNavigateData('targetIndex');
            if (navigateToStoredNode(nodeKey)) return true;
        } catch {}

        try {
            const nodeKey = await this.checkCrossSiteNavigate();
            if (navigateToStoredNode(nodeKey)) return true;
        } catch {}

        return this.restoreSavedScrollPosition();
    }

    setupAutoBottomJumpTracking() {
        const canSend = () => {
            const button = this.adapter.getComposerSubmitButton?.();
            return !!button && !button.disabled && button.getAttribute('disabled') === null
                && button.getAttribute('aria-disabled') !== 'true'
                && button.getAttribute('data-testid') !== 'stop-button'
                && !this.adapter.isAIGenerating?.();
        };
        const onSendButton = (event) => {
            const button = this.adapter.getComposerSubmitButton?.();
            if (event.button > 0 || !canSend() || !button.contains?.(event.target)) return;
            this._capturePotentialMessageSendSnapshot({ preserveRecent: event.type !== 'pointerdown' });
        };
        this.onPotentialSendPointerDown = onSendButton;
        this.onPotentialSendClick = onSendButton;
        this.onPotentialSendKeyDown = (event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 || !canSend()) return;
            const prompt = this.adapter.getComposerRoot?.();
            if (prompt?.contains?.(event.target) && event.target?.closest?.('textarea, [contenteditable="true"]')) {
                this._capturePotentialMessageSendSnapshot();
            }
        };
        this.onPotentialSendSubmit = (event) => {
            if (canSend() && this.adapter.getComposerRoot?.()?.contains?.(event.target)) {
                this._capturePotentialMessageSendSnapshot({ preserveRecent: true });
            }
        };
        this.onUserScrollIntent = (event) => {
            if (this.adapter.getComposerRoot?.()?.contains?.(event.target)) return;
            if (event.type === 'keydown') {
                if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)
                    || event.target?.closest?.('input, textarea, [contenteditable="true"]')) return;
            } else if (!this.scrollContainer?.contains?.(event.target)
                && !this.ui.timelineBar?.contains?.(event.target)) return;
            this.cancelScrollNavigation();
            this._clearAutoBottomJumpTracking();
        };
        document.addEventListener('pointerdown', this.onPotentialSendPointerDown, true);
        document.addEventListener('click', this.onPotentialSendClick, true);
        document.addEventListener('keydown', this.onPotentialSendKeyDown, true);
        document.addEventListener('submit', this.onPotentialSendSubmit, true);
        document.addEventListener('wheel', this.onUserScrollIntent, { capture: true, passive: true });
        document.addEventListener('touchmove', this.onUserScrollIntent, { capture: true, passive: true });
        document.addEventListener('keydown', this.onUserScrollIntent, true);
        document.addEventListener('pointerdown', this.onUserScrollIntent, true);
    }

    _clearAutoBottomJumpTracking() {
        this.pendingAutoBottomJump = null;
        this._pendingMessageSendSnapshot = null;
        this._lastScrollSnapshot = null;
        this._lastPreBottomScrollSnapshot = null;
        this._lastUserScrollIntentAt = Date.now();
    }

    _createScrollSnapshot() {
        if (!this.scrollContainer || !this.markers?.length) return null;
        const activeId = this.pendingActiveId || this.activeTurnId;
        const activeIndex = this.markers.findIndex(marker => marker.id === activeId);
        const totalCount = this.markers.length;
        const scrollTop = this._getScrollTop();
        const { maxScrollTop, clientHeight } = this._getCleanScrollMetrics();
        const anchor = this.captureScrollAnchor(scrollTop, true);
        return {
            scrollTop,
            anchor,
            slotAnchor: this.captureTemporaryPinSlotAnchor(scrollTop, anchor),
            activeIndex,
            totalCount,
            isLast: activeIndex === totalCount - 1,
            // 激活最后一个问题不代表读到了回答底部；只在拿不到尺寸时回退到旧判断。
            isAtBottom: Number.isFinite(maxScrollTop) && clientHeight > 0
                ? maxScrollTop - scrollTop <= this.AUTO_BOTTOM_JUMP_BOTTOM_TOLERANCE : undefined,
            timestamp: Date.now(),
        };
    }

    _recordScrollSnapshot() {
        const snapshot = this._createScrollSnapshot();
        if (!snapshot) return;

        const previousSnapshot = this._lastScrollSnapshot;
        const totalCount = snapshot.totalCount;

        if (this._isUsablePreBottomSnapshot(snapshot, totalCount)) {
            this._lastPreBottomScrollSnapshot = snapshot;
        } else if (
            (snapshot.isAtBottom ?? snapshot.isLast) &&
            this._isUsablePreBottomSnapshot(previousSnapshot, totalCount) &&
            Math.abs(snapshot.scrollTop - previousSnapshot.scrollTop) >= this.AUTO_BOTTOM_JUMP_MIN_DELTA
        ) {
            this._lastPreBottomScrollSnapshot = previousSnapshot;
        }

        this._lastScrollSnapshot = snapshot;
    }

    _capturePotentialMessageSendSnapshot({ preserveRecent = false } = {}) {
        if (this.adapter?.isReverseScroll?.()) return false;
        this.cancelScrollNavigation();

        // pointerdown 后，聚焦或宿主处理可能已滚动；click/submit 保留同一次发送的最早位置。
        const previous = this._pendingMessageSendSnapshot;
        if (preserveRecent && previous && Date.now() - previous.timestamp < 1000) {
            return this._isUsablePreBottomSnapshot(previous, previous.totalCount);
        }

        const snapshot = this._createScrollSnapshot();
        if (!snapshot) return false;

        this.pendingAutoBottomJump = null;
        this._pendingMessageSendSnapshot = snapshot;
        this._lastUserScrollIntentAt = 0;
        return this._isUsablePreBottomSnapshot(snapshot, snapshot.totalCount);
    }

    _isUsablePreBottomSnapshot(snapshot, previousCount) {
        return !!snapshot &&
            Number.isFinite(snapshot.scrollTop) &&
            snapshot.totalCount === previousCount &&
            (typeof snapshot.isAtBottom === 'boolean' ? !snapshot.isAtBottom
                : snapshot.isLast === false && snapshot.activeIndex >= 0 && snapshot.activeIndex < previousCount - 1);
    }

    _captureAutoBottomJumpCandidate(previousCount, currentCount) {
        if (!this.scrollContainer || !this.markers?.length) return false;
        if (currentCount <= previousCount || previousCount <= 0) return false;
        if (this.adapter?.isReverseScroll?.()) return false;

        const snapshot = this._lastScrollSnapshot;
        const now = Date.now();
        const sendSnapshot = this._pendingMessageSendSnapshot;
        const sendSnapshotIsRecent =
            sendSnapshot &&
            sendSnapshot.totalCount === previousCount &&
            now - sendSnapshot.timestamp <= this.AUTO_BOTTOM_JUMP_SEND_SNAPSHOT_MS;
        const sendSnapshotUsable =
            sendSnapshotIsRecent &&
            this._isUsablePreBottomSnapshot(sendSnapshot, previousCount);
        const sendSnapshotBlocksFallback =
            sendSnapshotIsRecent &&
            (sendSnapshot.isAtBottom ?? sendSnapshot.isLast) === true;

        if (!sendSnapshotIsRecent && now - this._lastUserScrollIntentAt < this.AUTO_BOTTOM_JUMP_PRE_SNAPSHOT_MS) return false;

        if (sendSnapshot && !sendSnapshotIsRecent) {
            this._pendingMessageSendSnapshot = null;
        }

        if (sendSnapshotBlocksFallback) {
            this._pendingMessageSendSnapshot = null;
            return false;
        }

        const snapshotUsable = this._isUsablePreBottomSnapshot(snapshot, previousCount)
            && now - snapshot.timestamp <= this.AUTO_BOTTOM_JUMP_PRE_SNAPSHOT_MS;
        const preBottomSnapshot = this._lastPreBottomScrollSnapshot;
        const overwrittenSnapshotUsable =
            !snapshotUsable &&
            this._isUsablePreBottomSnapshot(preBottomSnapshot, previousCount) &&
            (snapshot?.isAtBottom ?? snapshot?.isLast) === true &&
            snapshot.totalCount === previousCount &&
            Number.isFinite(snapshot.scrollTop) &&
            now - snapshot.timestamp <= this.AUTO_BOTTOM_JUMP_PRE_SNAPSHOT_MS &&
            now - preBottomSnapshot.timestamp <= this.AUTO_BOTTOM_JUMP_PRE_SNAPSHOT_MS &&
            snapshot.scrollTop - preBottomSnapshot.scrollTop >= this.AUTO_BOTTOM_JUMP_MIN_DELTA;

        if (!sendSnapshotUsable && !snapshotUsable && !overwrittenSnapshotUsable) return false;

        const origin = sendSnapshotUsable ? sendSnapshot : snapshotUsable ? snapshot : preBottomSnapshot;

        this.pendingAutoBottomJump = {
            scrollTop: Math.max(0, origin.scrollTop),
            anchor: origin.anchor,
            slotAnchor: origin.slotAnchor,
            previousCount,
            currentCount,
            createdAt: now,
            expiresAt: now + this.AUTO_BOTTOM_JUMP_PENDING_MS,
        };
        if (overwrittenSnapshotUsable) {
            this._lastPreBottomScrollSnapshot = null;
        }
        if (sendSnapshotIsRecent) {
            this._pendingMessageSendSnapshot = null;
        }
        return true;
    }

    _maybeApplyPendingAutoBottomJumpPin() {
        const now = Date.now();
        const send = this._pendingMessageSendSnapshot;
        if (send && now - send.timestamp > this.AUTO_BOTTOM_JUMP_SEND_SNAPSHOT_MS) {
            this._pendingMessageSendSnapshot = null;
        } else if (!this.pendingAutoBottomJump && this._isUsablePreBottomSnapshot(send, send?.totalCount)
            && (this.markers.length > send.totalCount || this.adapter.isAIGenerating?.())) {
            // 宿主可能先跳底再挂载提问；返回点不依赖 marker 数量变化的先后顺序。
            this.pendingAutoBottomJump = {
                scrollTop: send.scrollTop,
                anchor: send.anchor,
                slotAnchor: send.slotAnchor,
                previousCount: send.totalCount,
                currentCount: this.markers.length,
                createdAt: send.timestamp,
                expiresAt: send.timestamp + this.AUTO_BOTTOM_JUMP_SEND_SNAPSHOT_MS,
            };
        }
        const pending = this.pendingAutoBottomJump;
        if (!pending) return false;

        if (!this.scrollContainer || !this.markers?.length) {
            this.pendingAutoBottomJump = null;
            return false;
        }

        if (pending.expiresAt && Date.now() > pending.expiresAt) {
            this.pendingAutoBottomJump = null;
            return false;
        }

        const activeId = this.pendingActiveId || this.activeTurnId;
        const activeIndex = this.markers.findIndex(marker => marker.id === activeId);
        const currentScrollTop = this._getScrollTop();
        const { maxScrollTop, clientHeight } = this._getCleanScrollMetrics();
        const last = this.markers[this.markers.length - 1];
        const atDestination = Number.isFinite(maxScrollTop) && clientHeight > 0
            ? maxScrollTop - currentScrollTop <= this.AUTO_BOTTOM_JUMP_BOTTOM_TOLERANCE
                || (this.markers.length > pending.previousCount && Number.isFinite(last.offsetTop)
                    && Math.abs(currentScrollTop - last.offsetTop) <= this.ACTIVATE_AHEAD)
            : activeIndex === this.markers.length - 1;
        if (!atDestination || currentScrollTop - pending.scrollTop < this.AUTO_BOTTOM_JUMP_MIN_DELTA) {
            return false;
        }

        this.pendingAutoBottomJump = null;
        this._pendingMessageSendSnapshot = null;
        this._lastScrollSnapshot = null;
        this._lastPreBottomScrollSnapshot = null;

        if (this.temporaryPin) {
            return this._showAutoBottomJumpFlashCandidate(pending);
        }

        return this.setTemporaryPinAtScrollTop(pending.scrollTop, null, pending);
    }

    _showAutoBottomJumpFlashCandidate(position) {
        if (!this.ui?.trackContent || !Number.isFinite(position.scrollTop)) return false;

        this._clearAutoBottomJumpFlashCandidate();

        const pinMarker = document.createElement('button');
        pinMarker.className = 'timeline-pin-marker timeline-pin-marker-flash';
        pinMarker.type = 'button';
        pinMarker.setAttribute('aria-label', chrome.i18n.getMessage('useNewReturnPoint') || 'Use new return point');
        pinMarker.style.setProperty('--timeline-pin-y', `${this.getTemporaryPinTrackY(position)}px`);

        pinMarker.addEventListener('click', (e) => {
            e.stopPropagation();
            this.setTemporaryPinAtScrollTop(position.scrollTop, null, position);
        });

        this.ui.trackContent.appendChild(pinMarker);
        this.autoBottomJumpFlash = { element: pinMarker, position };
        if (this.ui.wrapper) this.updateTimelineGeometry();
        this.autoBottomJumpFlashTimer = setTimeout(() => {
            const hasExtraSlot = Number.isFinite(this.autoBottomJumpFlash?.trackY);
            this._clearAutoBottomJumpFlashCandidate();
            if (hasExtraSlot) this.updateTimelineGeometry();
        }, this.AUTO_BOTTOM_JUMP_CONFIRM_MS);
        return true;
    }

    _clearAutoBottomJumpFlashCandidate() {
        if (this.autoBottomJumpFlashTimer !== null) {
            try { clearTimeout(this.autoBottomJumpFlashTimer); } catch {}
            this.autoBottomJumpFlashTimer = null;
        }

        this.autoBottomJumpFlash?.element.remove();
        this.autoBottomJumpFlash = null;
    }
    
    handleTemporaryPinShortcut(event) {
        if (event.defaultPrevented || event.isComposing || event.repeat ||
            !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
            event.code !== 'KeyQ' || event.getModifierState?.('AltGraph')) return false;
        if (this.getTimelineFeatures()?.timeline_tooltipActions !== true ||
            !this.isPlatformEnabled() || !this.scrollContainer) return false;

        event.preventDefault();
        this.toggleCurrentTemporaryPin();
        return true;
    }

    async toggleCurrentTemporaryPin() {
        if (!this.scrollContainer) {
            window.globalToastManager?.info?.(chrome.i18n.getMessage('pinNoTarget') || 'No answer to pin yet');
            return false;
        }

        if (this._apiTimelineMode) this._recalcMarkerPositions();
        return this.setTemporaryPinAtScrollTop(this._getScrollTop());
    }

    updateTempPinButtonState() {
        const btn = this.ui?.tempPinBtn;
        if (!btn) return;

        btn.classList.remove('active');
        btn.removeAttribute('aria-pressed');
        btn.setAttribute('aria-label', chrome.i18n.getMessage('pinChatAction') || 'Pin chat');
    }

    clearTimelineHoverCascade() {
        this.ui?.timelineBar
            ?.querySelectorAll('.timeline-neighbor-1, .timeline-neighbor-2')
            .forEach(line => line.classList.remove('timeline-neighbor-1', 'timeline-neighbor-2'));
    }

    /**
     * 按时间轴上的真实槽位顺序扩展相邻刻度。
     * Pin 是独立槽位，因此黄色线与问题线使用同一套邻近关系。
     */
    setTimelineHoverCascade(target) {
        this.clearTimelineHoverCascade();
        if (!target || !this.ui?.timelineBar) return false;

        const entries = [];
        this.markers.forEach((marker, index) => {
            const element = marker.dotElement;
            if (!element || !this.ui.timelineBar.contains(element)) return;
            const y = Number(this.yPositions?.[index]);
            if (Number.isFinite(y)) entries.push({ element, y });
        });

        const pinElement = this.ui.timelineBar.querySelector('.timeline-pin-marker-current');
        const pinY = Number(this.temporaryPin?.trackY);
        if (pinElement && Number.isFinite(pinY)) {
            entries.push({ element: pinElement, y: pinY });
        }

        entries.sort((a, b) => a.y - b.y);
        const targetIndex = entries.findIndex(entry => entry.element === target);
        if (targetIndex === -1) return false;

        for (const distance of [1, 2]) {
            const className = `timeline-neighbor-${distance}`;
            entries[targetIndex - distance]?.element.classList.add(className);
            entries[targetIndex + distance]?.element.classList.add(className);
        }
        return true;
    }

    setPinNavigationActive(active) {
        const nextActive = !!active && !!this.temporaryPin;
        this.pinNavigationActive = nextActive;
        this.ui?.timelineBar?.classList.toggle('ait-pin-location-active', nextActive);

        const pinMarker = this.ui?.timelineBar?.querySelector('.timeline-pin-marker-current');
        if (nextActive) {
            pinMarker?.setAttribute('aria-current', 'location');
        } else {
            pinMarker?.removeAttribute?.('aria-current');
        }
        return nextActive;
    }

    syncPinNavigationState() {
        if (!this.pinNavigationActive) return false;
        const currentScrollTop = Number(this.scrollContainer?.scrollTop);
        if (
            !this.temporaryPin ||
            !Number.isFinite(currentScrollTop) ||
            Math.abs(currentScrollTop - this.temporaryPin.scrollTop) > this.PIN_NAVIGATION_TOLERANCE
        ) {
            this.setPinNavigationActive(false);
            return false;
        }
        return true;
    }

    getTemporaryPinVisualN(scrollTop) {
        const scrollOffset = this.adapter?.getScrollOffset?.() ?? 0;
        const contentOffset = scrollTop + scrollOffset;
        const firstOffset = this.firstUserTurnOffset || this.markers?.[0]?.offsetTop || 0;
        const span = Math.max(1, this.contentSpanPx || 1);
        const n = (contentOffset - firstOffset) / span;
        return Math.max(0, Math.min(1, Math.round(n * 1000000) / 1000000));
    }

    captureTemporaryPinSlotAnchor(scrollTop, anchor) {
        if (anchor?.questionId) return { markerId: anchor.questionId, after: true };
        if (this._apiTimelineMode && anchor?.key) {
            // 虚拟列表可能已替换当前轮次，而时间线仍引用旧元素。
            // 如果阅读锚点能直接定位提问，两个位置应共用同一轮次。
            const marker = this.markerMap.get(anchor.key.userId) || this._findMarkerByNodeKey(anchor.key.nodeId);
            if (marker) return { markerId: marker.id, after: true };
        }

        const readingLine = scrollTop + (this.adapter.getScrollOffset?.() ?? 0);
        let precedingId = null;
        for (const marker of this.markers) {
            // 虚拟列表中的提问可以有刻度而没有可测量的位置。
            if (this._apiTimelineMode && (!marker.element?.isConnected || marker.offsetTop === null)) continue;
            if (!Number.isFinite(marker.offsetTop)) return null;
            if (marker.offsetTop > readingLine) {
                return { markerId: precedingId ?? marker.id, after: precedingId !== null };
            }
            precedingId = marker.id;
        }
        const markerId = precedingId ?? (this._apiTimelineMode ? this.pendingActiveId || this.activeTurnId : null);
        return markerId === null ? null : { markerId, after: true };
    }

    /**
     * Pin 只表示位于哪两个问题之间，不再表示区间内的百分比。
     * 返回值是独立槽位索引：0 在第一个问题前，N 在最后一个问题后。
     */
    getTemporaryPinSlotIndex(scrollTop, sourceMarkerId = null, slotAnchor = null) {
        const markerCount = this.markers.length;
        if (markerCount === 0) return 0;

        const markerId = sourceMarkerId ?? slotAnchor?.markerId;
        if (markerId != null) {
            const markerIndex = this.markers.findIndex(marker => marker.id === markerId);
            if (markerIndex >= 0) return markerIndex + (sourceMarkerId != null || slotAnchor.after ? 1 : 0);
        }

        const scrollOffset = this.adapter?.getScrollOffset?.() ?? 0;
        const contentOffset = scrollTop + scrollOffset;
        const hasUsableOffsets = this.markers.every(marker => Number.isFinite(marker.offsetTop));
        if (hasUsableOffsets) {
            const nextMarkerIndex = this.markers.findIndex(marker => marker.offsetTop > contentOffset);
            return nextMarkerIndex === -1 ? markerCount : nextMarkerIndex;
        }

        return Math.max(0, Math.min(markerCount, Math.round(this.getTemporaryPinVisualN(scrollTop) * markerCount)));
    }

    getTemporaryPinTrackY({ scrollTop, sourceMarkerId, slotAnchor, trackY }) {
        if (Number.isFinite(trackY)) return trackY;

        const slotIndex = this.getTemporaryPinSlotIndex(scrollTop, sourceMarkerId, slotAnchor);
        const markerCount = this.markers.length;
        let gap = 12;
        try { gap = this.getCompactGap(); } catch {}

        if (this.yPositions?.length === markerCount && markerCount > 0) {
            if (slotIndex <= 0) return this.yPositions[0] - gap;
            if (slotIndex >= markerCount) return this.yPositions[markerCount - 1] + gap;
            return (this.yPositions[slotIndex - 1] + this.yPositions[slotIndex]) / 2;
        }

        let pad = 0;
        try { pad = this.getTrackPadding(); } catch {}
        return pad + slotIndex * gap;
    }

    setTemporaryPinAtScrollTop(scrollTop, sourceMarkerId = null, position = null) {
        if (!Number.isFinite(scrollTop)) return false;

        this._clearAutoBottomJumpFlashCandidate();
        this.setPinNavigationActive(false);

        this.markers.forEach(marker => {
            marker.pinned = false;
            this.updatePinIcon(marker);
        });
        this.pinned.clear();
        this.pinnedIndexes.clear();

        const anchor = position ? position.anchor : this.captureScrollAnchor(scrollTop, sourceMarkerId == null);
        const slotAnchor = position || sourceMarkerId != null
            ? position?.slotAnchor : this.captureTemporaryPinSlotAnchor(scrollTop, anchor);
        this.temporaryPin = {
            scrollTop,
            anchor,
            slotAnchor,
            sourceMarkerId,
            visualN: this.getTemporaryPinVisualN(scrollTop),
        };

        if (sourceMarkerId) {
            this.pinned.add(sourceMarkerId);
        }

        if (this.ui?.wrapper && this.ui?.trackContent) {
            this.updateTimelineGeometry();
        } else {
            this.temporaryPin.trackY = this.getTemporaryPinTrackY(this.temporaryPin);
            this.renderPinMarkers();
        }
        this.updateTempPinButtonState();
        return true;
    }

    clearTemporaryPin() {
        this._clearAutoBottomJumpFlashCandidate();
        this.setPinNavigationActive(false);
        this.temporaryPin = null;
        this.markers.forEach(marker => {
            marker.pinned = false;
            this.updatePinIcon(marker);
        });
        this.pinned.clear();
        this.pinnedIndexes.clear();
        if (this.ui?.wrapper && this.ui?.trackContent) {
            this.updateTimelineGeometry();
        } else {
            this.renderPinMarkers();
        }
        this.updateTempPinButtonState();
    }

    _showNodeNavigationLoading(controller) {
        const i18n = typeof TimelineI18n !== 'undefined' ? TimelineI18n : null;
        const panel = document.createElement('div');
        panel.className = 'ait-node-navigation-loading';
        panel.setAttribute('role', 'status');
        panel.setAttribute('aria-live', 'polite');
        const icon = document.createElement('span');
        icon.className = 'ait-node-navigation-icon';
        icon.setAttribute('aria-hidden', 'true');
        const spinner = document.createElement('span');
        spinner.className = 'ait-node-navigation-spinner';
        spinner.setAttribute('aria-hidden', 'true');
        icon.appendChild(spinner);
        const content = document.createElement('div');
        content.className = 'ait-node-navigation-content';
        const title = document.createElement('div');
        title.className = 'ait-node-navigation-title';
        title.textContent = i18n?.getMessage('timelineNodeLoading') || '正在滚动到目标对话…';
        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.textContent = i18n?.getMessage('commonCancel') || '取消';
        cancelButton.addEventListener('click', () => controller.abort('cancel-navigation'));
        content.appendChild(title);
        panel.append(icon, content, cancelButton);
        document.body.appendChild(panel);
        const onEscape = event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            controller.abort('cancel-navigation');
        };
        const close = () => {
            panel.remove();
            document.removeEventListener('keydown', onEscape, true);
            controller.signal.removeEventListener('abort', close);
        };
        document.addEventListener('keydown', onEscape, true);
        controller.signal.addEventListener('abort', close, { once: true });
        return {
            close,
            showFailure: onRetry => {
                panel.setAttribute('role', 'alert');
                spinner.remove();
                icon.textContent = '!';
                title.textContent = i18n?.getMessage('timelineNodeLoadFailed') || '该提问暂未加载，请稍后重试';
                cancelButton.textContent = i18n?.getMessage('commonCancel') || '取消';
                const retryButton = document.createElement('button');
                retryButton.type = 'button';
                retryButton.textContent = i18n?.getMessage('timelineNodeRetry') || '重试';
                retryButton.addEventListener('click', () => {
                    retryButton.disabled = true;
                    onRetry();
                });
                panel.insertBefore(retryButton, cancelButton);
            }
        };
    }

    _isNavigationTargetReady(element) {
        return element?.isConnected
            && (this.adapter.isTimelineTargetInScope?.(element, this.conversationContainer) ?? true)
            && (this.adapter.isTimelineTargetReady?.(element) ?? true);
    }

    _waitForNodeNavigation(signal) {
        return new Promise(resolve => {
            const finish = () => {
                clearTimeout(timer);
                signal.removeEventListener('abort', finish);
                resolve();
            };
            const timer = setTimeout(finish, 250);
            signal.addEventListener('abort', finish, { once: true });
            if (signal.aborted) finish();
        });
    }

    _startNodeNavigation(getMarker, { waitForTarget = false, restartHistory = false } = {}) {
        if (this._destroyed || this.adapter.supportsDeferredNodeNavigation?.() !== true) return false;
        this._markerNavigationController?.abort('superseded-navigation');
        const controller = new AbortController();
        this._markerNavigationController = controller;
        const task = { status: 'loading', getMarker };
        this._nodeNavigationTask = task;
        const deadline = Date.now() + 120000;
        const isReady = element => this._isNavigationTargetReady(element);

        let loading = null;
        const ensureLoading = () => loading ||= this._showNodeNavigationLoading(controller);
        const cleanup = () => {
            loading?.close();
            loading = null;
            controller.signal.removeEventListener('abort', onAbort);
            if (this._nodeNavigationTask === task) this._nodeNavigationTask = null;
        };
        const onAbort = () => {
            task.status = 'cancelled';
            cleanup();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
        const navigate = async () => {
            if (waitForTarget) this.adapter.syncCapturedChatsData?.({ force: true, restartHistory });
            while (!controller.signal.aborted && this.isCurrentPage() && Date.now() < deadline) {
                const marker = getMarker();
                if (!marker) {
                    ensureLoading();
                    await this._waitForNodeNavigation(controller.signal);
                    continue;
                }
                let element = marker.element;
                if (!isReady(element)) {
                    ensureLoading();
                    if (this.adapter.resolveTimelineTarget) {
                        const conversationContainer = this.conversationContainer;
                        const scrollContainer = this.scrollContainer;
                        const isScopeCurrent = () => this.conversationContainer === conversationContainer
                            && this.scrollContainer === scrollContainer;
                        const filterRows = rows => this._routeRows.filter(this.adapter, rows, this._rowRoute);
                        element = await this.adapter.resolveTimelineTarget(marker, scrollContainer,
                            controller.signal, undefined, { deadline, waitForTarget, conversationContainer, isScopeCurrent, filterRows });
                        if (!isScopeCurrent()) continue;
                        if (!isReady(element) && !waitForTarget) return false;
                    }
                    if (controller.signal.aborted || this._destroyed) return false;
                    if (!isReady(element)) {
                        await this._waitForNodeNavigation(controller.signal);
                        continue;
                    }
                }
                if (controller.signal.aborted || !this.markerMap.has(marker.id)) return false;
                this.smoothScrollTo(element, 400);
                return true;
            }
            return false;
        };
        task.promise = (async () => {
            try {
                if (await navigate()) {
                    task.status = 'reached';
                    cleanup();
                    return true;
                }
            } catch {}
            if (controller.signal.aborted || !this.isCurrentPage()) {
                cleanup();
                return false;
            }
            task.status = 'failed';
            ensureLoading().showFailure(() => {
                if (!controller.signal.aborted && !this._destroyed) {
                    this._startNodeNavigation(getMarker, { waitForTarget, restartHistory: true });
                }
            });
            return false;
        })();
        return true;
    }

    /**
     * ✅ 对外 API：根据索引滚动到指定节点
     * @param {number} index - 节点索引（0-based），支持负数（-1 表示最后一个）
     * @returns {boolean} - 是否成功滚动
     */
    scrollToIndex(index) {
        if (!this.isCurrentPage() || !this.markers || this.markers.length === 0) return false;
        
        // 支持负数索引（如 -1 表示最后一个）
        let targetIndex = index;
        if (index < 0) {
            targetIndex = this.markers.length + index;
        }
        
        // 边界检查
        if (targetIndex < 0 || targetIndex >= this.markers.length) return false;
        
        const marker = this.markers[targetIndex];
        this.setPinNavigationActive(false);

        if (this.adapter.supportsDeferredNodeNavigation?.() !== true) {
            if (!marker?.element) return false;
            this.smoothScrollTo(marker.element);
            return true;
        }
        if (!marker) return false;
        if (this._isNavigationTargetReady(marker.element)) {
            this._markerNavigationController?.abort('superseded-navigation');
            this.smoothScrollTo(marker.element);
            return true;
        }
        if (!this.adapter.resolveTimelineTarget) return false;

        this._markerNavigationController?.abort('superseded-navigation');
        const controller = new AbortController();
        this._markerNavigationController = controller;
        const deadline = Date.now() + 120000;

        let loading = null;
        const closeLoading = () => {
            if (!loading) return;
            loading.close();
            loading = null;
        };
        const cleanup = () => {
            closeLoading();
            controller.signal.removeEventListener('abort', cleanup);
        };
        controller.signal.addEventListener('abort', cleanup, { once: true });

        const navigate = async () => {
            let element = marker.element;
            while (!controller.signal.aborted && this.isCurrentPage() && Date.now() < deadline) {
                if (!this._isNavigationTargetReady(element)) {
                    const conversationContainer = this.conversationContainer;
                    const scrollContainer = this.scrollContainer;
                    const isScopeCurrent = () => this.conversationContainer === conversationContainer
                        && this.scrollContainer === scrollContainer;
                    const filterRows = rows => this._routeRows.filter(this.adapter, rows, this._rowRoute);
                    loading = this._showNodeNavigationLoading(controller);
                    element = await this.adapter.resolveTimelineTarget(marker, scrollContainer,
                        controller.signal, undefined, {
                            deadline,
                            waitForTarget: true,
                            conversationContainer,
                            isScopeCurrent,
                            filterRows
                        });
                    closeLoading();
                    if (controller.signal.aborted || !this.isCurrentPage()) return false;
                    if (!isScopeCurrent()) {
                        element = null;
                        continue;
                    }
                    if (!this._isNavigationTargetReady(element)) return false;
                }
                this.smoothScrollTo(element, 400);
                return true;
            }
            return false;
        };
        const showFailure = () => {
            if (!controller.signal.aborted && this.isCurrentPage()) {
                const i18n = typeof TimelineI18n !== 'undefined' ? TimelineI18n : null;
                this.showErrorToast?.(i18n?.getMessage('timelineNodeLoadFailed') || '该提问暂未加载，请稍后重试');
            }
        };
        void navigate().then(reached => { if (!reached) showFailure(); }).catch(showFailure).finally(cleanup);
        return true;
    }
    
    /**
     * ✅ 对外 API：滚动到最后一个节点（底部）
     * @returns {boolean} - 是否成功滚动
     */
    scrollToLast() {
        return this.scrollToIndex(-1);
    }
    
    /**
     * ✅ 对外 API：滚动到第一个节点（顶部）
     * @returns {boolean} - 是否成功滚动
     */
    scrollToFirst() {
        return this.scrollToIndex(0);
    }
    
    smoothScrollTo(targetElement, duration = 600) {
        if (!targetElement || !this.scrollContainer) return;
        this._clearAutoBottomJumpTracking();
        const key = this.adapter.getTimelineTurnKey?.(targetElement);
        const markerId = this.markers?.find(marker => marker.element === targetElement)?.id;
        const scrollOffset = this.adapter?.getScrollOffset?.() ?? 30;
        this._startScrollNavigation(() => {
            if (!targetElement?.isConnected) {
                targetElement = this.adapter.findTimelineTurn?.(key)
                    || this.markerMap?.get(markerId)?.element;
            }
            if (!targetElement?.isConnected) return null;
            return this._getMessageContentTop(targetElement) - scrollOffset;
        }, duration);
    }

    cancelScrollNavigation() {
        if (this._scrollNavigation?.rafId != null) cancelAnimationFrame(this._scrollNavigation.rafId);
        this._scrollNavigation = null;
        this._scrollNavigationVersion = (this._scrollNavigationVersion || 0) + 1;
    }

    _startScrollNavigation(getTargetPosition, duration) {
        this.cancelScrollNavigation();
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) duration = 0;
        const container = this.scrollContainer;
        const navigation = { rafId: null, startTime: null };
        this._scrollNavigation = navigation;
        const startPosition = this._getScrollTop();
        const animation = (currentTime) => {
            if (this._destroyed || this._scrollNavigation !== navigation || this.scrollContainer !== container) return;
            if (navigation.startTime === null) navigation.startTime = currentTime;
            const elapsed = currentTime - navigation.startTime;
            const requestedTarget = getTargetPosition();
            if (Number.isFinite(requestedTarget)) {
                const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
                const target = Number.isFinite(maxScrollTop)
                    ? Math.max(0, Math.min(maxScrollTop, requestedTarget)) : Math.max(0, requestedTarget);
                const progress = duration > 0 ? Math.min(elapsed / duration, 1) : 1;
                const position = startPosition + (target - startPosition) * this.easeInOutQuad(progress, 0, 1, 1);
                if (Math.abs(this._getScrollTop() - position) > 1) {
                    if (typeof container.scrollTo === 'function') container.scrollTo({ top: position, behavior: 'instant' });
                    else container.scrollTop = position;
                }
            }
            // Virtualized history can materialize after the animation. Keep a bounded
            // correction window; wheel/touch/keyboard input cancels it immediately.
            if (elapsed < duration + 1600) navigation.rafId = requestAnimationFrame(animation);
            else this._scrollNavigation = null;
        };
        navigation.rafId = requestAnimationFrame(animation);
    }
    
    easeInOutQuad(t, b, c, d) {
        t /= d / 2;
        if (t < 1) return c / 2 * t * t + b;
        t--;
        return -c / 2 * (t * (t - 2) - 1) + b;
    }

    updateActiveDotUI() {
        this.markers.forEach(marker => {
            marker.dotElement?.classList.toggle('active', marker.id === this.activeTurnId);
        });
    }

    debounce(func, delay, maxWait = 0) {
        let timeout = null;
        let deadline = null;
        let latestArgs;
        const cancel = () => {
            clearTimeout(timeout);
            clearTimeout(deadline);
            timeout = deadline = null;
        };
        const invoke = () => {
            cancel();
            if (!this._destroyed) func.apply(this, latestArgs);
        };
        const debounced = (...args) => {
            latestArgs = args;
            clearTimeout(timeout);
            timeout = setTimeout(invoke, delay);
            // 持续结构变化也必须刷新，不能让回答输出不断推迟新问题的显示。
            if (maxWait > 0 && deadline === null) deadline = setTimeout(invoke, maxWait);
        };
        debounced.cancel = cancel;
        return debounced;
    }

    // Read numeric CSS var from the timeline bar element
    getCSSVarNumber(el, name, fallback) {
        const v = getComputedStyle(el).getPropertyValue(name).trim();
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : fallback;
    }

    getTrackPadding() {
        if (!this.ui.timelineBar) return 12;
        return this.getCSSVarNumber(this.ui.timelineBar, '--ait-timeline-track-padding', 12);
    }

    getMinGap() {
        if (!this.ui.timelineBar) return 25;
        return this.getCSSVarNumber(this.ui.timelineBar, '--timeline-min-gap', 25);
    }

    /**
     * ✅ 获取紧凑模式的默认间距
     */
    getCompactGap() {
        if (!this.ui.timelineBar) return 12;
        return this.getCSSVarNumber(this.ui.timelineBar, '--timeline-compact-gap', 12);
    }

    /**
     * 横线时间线始终使用紧凑的顺序布局。
     * 旧的按文档比例铺满视口模式会让少量提问彼此离得过远。
     */
    shouldBeCompactMode() {
        return this.markers.length > 0;
    }

    /**
     * ✅ 更新紧凑模式状态
     */
    updateCompactMode() {
        const shouldBeCompact = this.shouldBeCompactMode();
        if (shouldBeCompact !== this.isCompactMode) {
            this.isCompactMode = shouldBeCompact;
            if (this.ui.timelineBar) {
                this.ui.timelineBar.classList.toggle('ait-compact-mode', this.isCompactMode);
            }
        }
    }

    // Enforce a minimum pixel gap between positions while staying within bounds
    applyMinGap(positions, minTop, maxTop, gap) {
        const n = positions.length;
        if (n === 0) return positions;
        const out = positions.slice();
        // Clamp first and forward pass (monotonic increasing)
        out[0] = Math.max(minTop, Math.min(positions[0], maxTop));
        for (let i = 1; i < n; i++) {
            const minAllowed = out[i - 1] + gap;
            out[i] = Math.max(positions[i], minAllowed);
        }
        // If last exceeds max, backward pass
        if (out[n - 1] > maxTop) {
            out[n - 1] = maxTop;
            for (let i = n - 2; i >= 0; i--) {
                const maxAllowed = out[i + 1] - gap;
                out[i] = Math.min(out[i], maxAllowed);
            }
            // Ensure first still within min
            if (out[0] < minTop) {
                out[0] = minTop;
                for (let i = 1; i < n; i++) {
                    const minAllowed = out[i - 1] + gap;
                    out[i] = Math.max(out[i], minAllowed);
                }
            }
        }
        // Final clamp
        for (let i = 0; i < n; i++) {
            if (out[i] < minTop) out[i] = minTop;
            if (out[i] > maxTop) out[i] = maxTop;
        }
        return out;
    }

    // Debounced scheduler: after resize/zoom settles, re-apply min-gap based on cached normalized positions
    scheduleMinGapCorrection() {
        this.resizeIdleTimer = TimelineUtils.clearTimerSafe(this.resizeIdleTimer);
        this.resizeIdleRICId = TimelineUtils.clearIdleCallbackSafe(this.resizeIdleRICId);
        
        this.resizeIdleTimer = setTimeout(() => {
            this.resizeIdleTimer = null;
            // Prefer idle callback to avoid contention; fallback to immediate
            try {
                if (typeof requestIdleCallback === 'function') {
                    this.resizeIdleRICId = requestIdleCallback(() => {
                        this.resizeIdleRICId = null;
                        this.reapplyMinGapAfterResize();
                    }, { timeout: TIMELINE_CONFIG.RESIZE_IDLE_TIMEOUT });
                    return;
                }
            } catch {}
            this.reapplyMinGapAfterResize();
        }, TIMELINE_CONFIG.RESIZE_IDLE_DELAY);
    }

    // Lightweight correction: map cached n -> pixel, apply min-gap, write back updated n
    reapplyMinGapAfterResize() {
        if (!this.ui.timelineBar || !this.ui.trackContent || this.markers.length === 0) return;
        this.updateTimelineGeometry();
        this.syncTimelineTrackToMain();
        this.updateVirtualRangeAndRender();
    }

    /** 用适配器的最新缓存补齐尚未加载的提问文本。 */
    refreshPlaceholderSummaries({ force = false } = {}) {
        return this.refreshMarkerSummaries({ placeholdersOnly: !force });
    }

    refreshMarkerSummaries({ placeholdersOnly = false } = {}) {
        let updatedCount = 0;
        this.markers.forEach(marker => {
            if (!marker.element) return;
            const previous = String(marker.summary || '').trim();
            if (placeholdersOnly && !this.adapter.isPlaceholderSummary?.(previous)) return;

            try {
                const fresh = String(this.adapter.extractText(marker.element) || '').trim();
                if (!fresh || this.adapter.isPlaceholderSummary?.(fresh) || fresh === previous) return;
                marker.summary = fresh;
                marker.dotElement?.setAttribute('aria-label', fresh);
                updatedCount++;
            } catch {}
        });
        return updatedCount;
    }

    /**
     * ✅ 优化：显示 Tooltip（使用全局管理器）
     */
    showTooltipForDot(dot) {
        if (!dot) return;
        
        const id = 'node-' + (dot.dataset.targetTurnId || '');
        let messageText = (dot.getAttribute('aria-label') || '').trim();
        if (this.adapter.isPlaceholderSummary?.(messageText)) {
            this.refreshPlaceholderSummaries();
            messageText = (dot.getAttribute('aria-label') || '').trim();
        }
        
        // 时间线预览只承担“识别提问”的职责，不混入时间、回答或操作按钮。
        const contentElement = this._buildNodeTooltipElement(dot, messageText);
        
        window.globalTooltipManager.show(id, 'node', dot, {
            element: contentElement
        }, {
            placement: 'left',
            maxWidth: 320,
            gap: 10,
            allowHover: false,
            noArrow: true
        });
    }
    
    /**
     * 构建仅包含提问文本的节点预览。
     */
    _buildNodeTooltipElement(dot, messageText) {
        const container = document.createElement('div');
        container.className = 'timeline-tooltip-container';

        const content = document.createElement('div');
        content.className = 'timeline-tooltip-content';
        content.textContent = messageText;
        container.appendChild(content);
        
        return container;
    }
    
    /**
     * ✅ 已废弃：完全使用 GlobalTooltipManager
     * 保留此方法签名以避免可能的调用错误
     */
    _showTooltipImmediate(dot) {
        console.warn('[TimelineManager] _showTooltipImmediate is deprecated, use GlobalTooltipManager instead');
        // 降级：使用全局管理器
        if (typeof window.globalTooltipManager !== 'undefined' && dot) {
            const id = dot.dataset.targetTurnId;
            const messageText = (dot.getAttribute('aria-label') || '').trim();
            const contentElement = this._buildNodeTooltipElement(dot, messageText);
            window.globalTooltipManager.show(id, 'node', dot, { element: contentElement });
        }
    }
    
    /**
     * ✅ 优化：获取 Tooltip 文本（提取为独立方法）
     */
    _getTooltipText(dot) {
        let text = (dot.getAttribute('aria-label') || '').trim();
        
        try {
            const id = dot.dataset.targetTurnId;
            if (id && this.starred.has(id)) {
                text = `★ ${text}`;
            }
        } catch {}
        
        return text;
    }

    hideTooltip(immediate = false) {
        window.globalTooltipManager.hide(immediate);
    }
    
    /**
     * ✅ 已废弃：完全使用 GlobalTooltipManager
     */
    placeTooltipAt(dot, placement, width, height) {
        console.warn('[TimelineManager] placeTooltipAt is deprecated, use GlobalTooltipManager instead');
    }
    
    /**
     * ✅ 已废弃：完全使用 GlobalTooltipManager
     */
    refreshTooltipForDot(dot) {
        console.warn('[TimelineManager] refreshTooltipForDot is deprecated, use GlobalTooltipManager instead');
    }
    
    /**
     * ✅ 更新 tooltip 中的星标状态（如果 tooltip 正在显示该节点）
     * 用于：当通过收藏面板或 storage 同步改变收藏状态时，更新已显示的 tooltip
     */
    _updateTooltipStarIfVisible(dotElement, turnId) {
        if (!dotElement || !turnId) return;
        
        try {
            // 检查 GlobalTooltipManager 是否正在显示此节点的 tooltip
            const tooltipManager = window.globalTooltipManager;
            if (!tooltipManager || !tooltipManager.state || !tooltipManager.state.isVisible) {
                return;
            }
            
            // 检查当前 tooltip 是否属于这个节点
            const currentId = tooltipManager.state.currentId;
            if (!currentId || !currentId.includes(turnId)) {
                return;
            }
            
            // 查找 tooltip 中的星标图标
            const tooltipInstances = tooltipManager.instances;
            for (const [type, instance] of tooltipInstances) {
                if (instance && instance.tooltip) {
                    const starSpan = instance.tooltip.querySelector('.timeline-tooltip-star');
                    if (starSpan && starSpan.dataset.targetTurnId === turnId) {
                        // 更新星标状态
                        const isStarred = this.starred.has(turnId);
                        if (isStarred) {
                            starSpan.classList.remove('not-starred');
                        } else {
                            starSpan.classList.add('not-starred');
                        }
                        break;
                    }
                }
            }
        } catch (e) {
            // 静默失败，不影响主流程
        }
    }

    /**
     * ✅ 更新时间轴高度和包装容器位置
     */
    updateTimelineHeight() {
        if (!this.ui.timelineBar || !this.ui.wrapper) return;
        
        const position = this.adapter.getTimelinePosition();
        if (!position || !position.top || !position.bottom) return;
        
        const defaultTop = parseInt(position.top, 10) || 100;
        const defaultBottom = parseInt(position.bottom, 10) || 100;
        
        // 统一使用默认高度
        const topValue = `${defaultTop}px`;
        const bottomValue = `${defaultBottom}px`;
        
        // 设置包装容器位置（包含时间轴和收藏按钮）
        this.ui.wrapper.style.top = topValue;
        if (position.right) {
            this.ui.wrapper.style.right = position.right;
            this.ui.wrapper.style.left = 'auto';
        } else if (position.left) {
            this.ui.wrapper.style.left = position.left;
            this.ui.wrapper.style.right = 'auto';
        }
        
        // 设置时间轴高度
        this.ui.timelineBar.style.height = `max(200px, calc(100vh - ${topValue} - ${bottomValue}))`;
        
        // ✅ 收藏按钮使用相对定位，不需要动态调整位置
    }
    
    /**
     * 更新时间轴几何布局
     * 
     * 使用固定中心距按提问顺序排列：
     * - 能放下时，整个刻度组在可用高度内垂直居中。
     * - 放不下时，内容高度自然增长，由内部轨道跟随主对话滚动。
     */
    updateTimelineGeometry() {
        if (!this.ui.timelineBar || !this.ui.trackContent) return;
        
        // ✅ 检查并更新紧凑模式
        this.updateCompactMode();
        
        const H = this.ui.timelineBar.clientHeight || 0;
        const pad = this.getTrackPadding();
        const N = this.markers.length;
        const pin = this.temporaryPin;
        const hasPinSlot = !!pin;
        const pinSlotIndex = hasPinSlot
            ? this.getTemporaryPinSlotIndex(pin.scrollTop, pin.sourceMarkerId, pin.slotAnchor)
            : -1;
        const flash = this.autoBottomJumpFlash;
        const sharesPinSlot = hasPinSlot && flash
            && this.getTemporaryPinSlotIndex(flash.position.scrollTop, null, flash.position.slotAnchor) === pinSlotIndex;
        const pinSlotCount = hasPinSlot ? (sharesPinSlot ? 2 : 1) : 0;

        const gap = this.getCompactGap();
        const slotCount = N + pinSlotCount;
        const totalHeight = Math.max(0, slotCount - 1) * gap;
        const requiredHeight = 2 * pad + totalHeight;
        this.contentHeight = Math.max(H, requiredHeight);
        this.scale = (H > 0) ? (this.contentHeight / H) : 1;
        try { this.ui.trackContent.style.height = `${this.contentHeight}px`; } catch {}

        const startY = requiredHeight <= H ? (H - totalHeight) / 2 : pad;
        const adjusted = this.markers.map((_, i) => {
            const slotIndex = i + (hasPinSlot && pinSlotIndex <= i ? pinSlotCount : 0);
            return startY + slotIndex * gap;
        });
        
        this.yPositions = adjusted;
        if (hasPinSlot) {
            this.temporaryPin.slotIndex = pinSlotIndex;
            this.temporaryPin.trackY = startY + pinSlotIndex * gap;
        }
        if (flash) flash.trackY = sharesPinSlot ? pin.trackY + gap : null;
        this.updateTimelineToolbarPosition();
        
        // ✅ 更新 dotN（经过 minGap 调整的圆点定位值）
        const usableForN = Math.max(1, this.contentHeight - 2 * pad);
        for (let i = 0; i < N; i++) {
            const top = adjusted[i];
            const dn = (top - pad) / usableForN;
            // dotN: 用于圆点 CSS 定位（经过 minGap 调整）
            this.markers[i].dotN = Math.max(0, Math.min(1, dn));
            if (this.markers[i].dotElement && !this.usePixelTop) {
                try { this.markers[i].dotElement.style.setProperty('--n', String(this.markers[i].dotN)); } catch {}
            }
        }
        // Pin 也必须跟随紧凑轨道的真实坐标，避免几何更新后偏离刻度。
        this.renderPinMarkers();
        if (this._cssVarTopSupported === null) {
            this._cssVarTopSupported = this.detectCssVarTopSupport(pad, usableForN);
            this.usePixelTop = !this._cssVarTopSupported;
        }
    }

    detectCssVarTopSupport(pad, usableC) {
        try {
            if (!this.ui.trackContent) return false;
            const test = document.createElement('button');
            test.className = 'ait-timeline-dot';
            test.style.visibility = 'hidden';
            test.style.pointerEvents = 'none';
            test.setAttribute('aria-hidden', 'true');
            const expected = pad + 0.5 * usableC;
            test.style.setProperty('--n', '0.5');
            this.ui.trackContent.appendChild(test);
            const cs = getComputedStyle(test);
            const topStr = cs.top || '';
            const px = parseFloat(topStr);
            test.remove();
            if (!Number.isFinite(px)) return false;
            return Math.abs(px - expected) <= TIMELINE_CONFIG.CSS_VAR_DETECTION_TOLERANCE;
        } catch {
            return false;
        }
    }

    syncTimelineTrackToMain() {
        if (!this.ui.track || !this.scrollContainer || !this.contentHeight) return;
        if (this._apiTimelineMode || this.adapter?.isReverseScroll?.()) {
            const index = this.markers.findIndex(marker => marker.id === this.activeTurnId);
            if (index >= 0 && Number.isFinite(this.yPositions?.[index])) {
                this.ui.track.scrollTop = Math.max(0, this.yPositions[index] - this.ui.track.clientHeight * 0.45);
            }
            this.updateTimelineToolbarPosition();
            return;
        }
        const scrollTop = this.scrollContainer.scrollTop;
        const ref = scrollTop + this.scrollContainer.clientHeight * 0.45;
        const span = Math.max(1, this.contentSpanPx || 1);
        const r = Math.max(0, Math.min(1, (ref - (this.firstUserTurnOffset || 0)) / span));
        const maxScroll = Math.max(0, this.contentHeight - (this.ui.track.clientHeight || 0));
        const target = Math.round(r * maxScroll);
        if (Math.abs((this.ui.track.scrollTop || 0) - target) > 1) {
            this.ui.track.scrollTop = target;
        }
        this.updateTimelineToolbarPosition();
    }

    updateTimelineToolbarPosition() {
        if (!this.ui?.wrapper || !this.ui?.timelineBar || !this.yPositions?.length) return false;

        const viewportHeight = this.ui.timelineBar.clientHeight || 0;
        const trackScrollTop = this.ui.track?.scrollTop || 0;
        const timelinePositions = Array.from(this.yPositions);
        if (Number.isFinite(this.temporaryPin?.trackY)) {
            timelinePositions.push(this.temporaryPin.trackY);
            timelinePositions.sort((a, b) => a - b);
        }
        const visiblePositions = timelinePositions
            .map(position => position - trackScrollTop)
            .filter(position => position >= 0 && (viewportHeight <= 0 || position <= viewportHeight));
        const lastVisibleY = visiblePositions.length > 0
            ? visiblePositions[visiblePositions.length - 1]
            : Math.max(0, Math.min(viewportHeight, timelinePositions[timelinePositions.length - 1] - trackScrollTop));

        this.ui.wrapper.style.setProperty('--timeline-toolbar-y', `${Math.round(lastVisibleY)}px`);
        return true;
    }

    updateVirtualRangeAndRender() {
        const localVersion = this.markersVersion;
        if (!this.ui.track || !this.ui.trackContent || this.markers.length === 0) return;
        const st = this.ui.track.scrollTop || 0;
        const vh = this.ui.track.clientHeight || 0;
        const buffer = Math.max(TIMELINE_CONFIG.VIRTUAL_BUFFER_MIN, vh);
        const minY = st - buffer;
        const maxY = st + vh + buffer;
        const start = this.lowerBound(this.yPositions, minY);
        const end = Math.max(start - 1, this.upperBound(this.yPositions, maxY));

        let prevStart = this.visibleRange.start;
        let prevEnd = this.visibleRange.end;
        const len = this.markers.length;
        // Clamp previous indices into current bounds to avoid undefined access
        if (len > 0) {
            prevStart = Math.max(0, Math.min(prevStart, len - 1));
            prevEnd = Math.max(-1, Math.min(prevEnd, len - 1));
        }
        if (prevEnd >= prevStart) {
            for (let i = prevStart; i < Math.min(start, prevEnd + 1); i++) {
                const m = this.markers[i];
                if (m && m.dotElement) { try { m.dotElement.remove(); } catch {} m.dotElement = null; }
            }
            for (let i = Math.max(end + 1, prevStart); i <= prevEnd; i++) {
                const m = this.markers[i];
                if (m && m.dotElement) { try { m.dotElement.remove(); } catch {} m.dotElement = null; }
            }
        } else {
            (this.ui.trackContent || this.ui.timelineBar).querySelectorAll('.ait-timeline-dot').forEach(n => n.remove());
            this.markers.forEach(m => { m.dotElement = null; });
        }

        const frag = document.createDocumentFragment();
        for (let i = start; i <= end; i++) {
            const marker = this.markers[i];
            if (!marker) continue;
            if (!marker.dotElement) {
                const dot = document.createElement('button');
                dot.className = 'ait-timeline-dot';
                dot.dataset.targetTurnId = marker.id;
                dot.setAttribute('aria-label', marker.summary);
                dot.setAttribute('tabindex', '0');
                try { dot.setAttribute('aria-describedby', 'global-tooltip-node'); } catch {}
                try { dot.style.setProperty('--n', String(marker.dotN || 0)); } catch {}
                if (this.usePixelTop) {
                    dot.style.top = `${Math.round(this.yPositions[i])}px`;
                }
                // Apply active state immediately if this is the active marker
                try { dot.classList.toggle('active', marker.id === this.activeTurnId); } catch {}
                // ✅ 添加：如果已收藏，添加 starred 类（标记点变橙金色）
                try { dot.classList.toggle('starred', this.starred.has(marker.id)); } catch {}
                // ✅ 添加：如果已标记，添加 pinned 类（CSS自动显示图钉）
                try { 
                    dot.classList.toggle('pinned', this.pinned.has(marker.id));
                } catch {}
                marker.dotElement = dot;
                frag.appendChild(dot);
            } else {
                try { marker.dotElement.style.setProperty('--n', String(marker.dotN || 0)); } catch {}
                if (this.usePixelTop) {
                    marker.dotElement.style.top = `${Math.round(this.yPositions[i])}px`;
                }
                // ✅ 移除：不再更新圆点的 starred 类
            }
        }
        if (localVersion !== this.markersVersion) return; // stale pass, abort
        if (frag.childNodes.length) this.ui.trackContent.appendChild(frag);
        this.visibleRange = { start, end };
        
        // ✅ 节点渲染完成后，重新渲染图钉
        requestAnimationFrame(() => {
            this.renderPinMarkers();
        });
    }

    lowerBound(arr, x) {
        let lo = 0, hi = arr.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (arr[mid] < x) lo = mid + 1; else hi = mid;
        }
        return lo;
    }

    upperBound(arr, x) {
        let lo = 0, hi = arr.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (arr[mid] <= x) lo = mid + 1; else hi = mid;
        }
        return lo - 1;
    }

    computePlacementInfo(dot) {
        // ✅ 使用 document.body 作为参考（tooltip 已经不由 Timeline 创建）
        const dotRect = dot.getBoundingClientRect();
        const vw = window.innerWidth;
        
        // ✅ 使用缓存的配置值
        const config = this.tooltipConfigCache || {};
        const arrowOut = config.arrowOut ?? 6;
        const baseGap = config.baseGap ?? 12;
        const boxGap = config.boxGap ?? 8;
        const maxW = config.maxW ?? 288;
        
        const gap = baseGap + Math.max(0, arrowOut) + Math.max(0, boxGap);
        const viewportPad = 8;
        const minW = 160;
        const leftAvail = Math.max(0, dotRect.left - gap - viewportPad);
        const rightAvail = Math.max(0, vw - dotRect.right - gap - viewportPad);
        let placement = (rightAvail > leftAvail) ? 'right' : 'left';
        let avail = placement === 'right' ? rightAvail : leftAvail;
        // choose width tier for determinism
        const tiers = [280, 240, 200, 160];
        const hardMax = Math.max(minW, Math.min(maxW, Math.floor(avail)));
        let width = tiers.find(t => t <= hardMax) || Math.max(minW, Math.min(hardMax, 160));
        // if no tier fits (very tight), try switching side
        if (width < minW && placement === 'left' && rightAvail > leftAvail) {
            placement = 'right';
            avail = rightAvail;
            const hardMax2 = Math.max(minW, Math.min(maxW, Math.floor(avail)));
            width = tiers.find(t => t <= hardMax2) || Math.max(120, Math.min(hardMax2, minW));
        } else if (width < minW && placement === 'right' && leftAvail >= rightAvail) {
            placement = 'left';
            avail = leftAvail;
            const hardMax2 = Math.max(minW, Math.min(maxW, Math.floor(avail)));
            width = tiers.find(t => t <= hardMax2) || Math.max(120, Math.min(hardMax2, minW));
        }
        width = Math.max(120, Math.min(width, maxW));
        return { placement, width };
    }

    /**
     * ✅ 优化：截断文本为 5 行（添加缓存 + Emoji 安全截断）
     */
    truncateToFiveLines(text, targetWidth, wantLayout = false) {
        try {
            if (!this.measureEl) {
                return wantLayout ? { text, height: 0 } : text;
            }
            
            // ✅ 优化：检查缓存
            const cacheKey = `${text}|${targetWidth}|${wantLayout}`;
            if (this.truncateCache.has(cacheKey)) {
                return this.truncateCache.get(cacheKey);
            }
            
            // ✅ 使用缓存的配置值
            const config = this.tooltipConfigCache || {};
            const lineH = config.lineH ?? 18;
            const padY = config.padY ?? 10;
            
            // ✅ 重新设计：maxH 应该是内容区的最大高度（5行 + padding）
            // measureEl 已经模拟了内容区的样式（有 padding），所以不需要加 border
            const maxH = Math.round(5 * lineH + 2 * padY);
            const ell = '…';
            const el = this.measureEl;
            el.style.width = `${Math.max(0, Math.floor(targetWidth))}px`;

            // fast path: full text fits within 5 lines
            el.textContent = String(text || '').replace(/\s+/g, ' ').trim();
            let h = el.offsetHeight;
            if (h <= maxH) {
                const result = wantLayout ? { text: el.textContent, height: h } : el.textContent;
                // ✅ 优化：存入缓存（限制大小避免内存泄漏）
                this._addToTruncateCache(cacheKey, result);
                return result;
            }

            // binary search longest prefix that fits
            const raw = el.textContent;
            let lo = 0, hi = raw.length, ans = 0;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                // ✅ 优化：使用 Emoji 安全截断
                const slice = this._safeSlice(raw, mid);
                el.textContent = slice.trimEnd() + ell;
                h = el.offsetHeight;
                if (h <= maxH) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
            }
            
            // ✅ 优化：最终截断也使用安全方法
            const out = (ans >= raw.length) ? raw : (this._safeSlice(raw, ans).trimEnd() + ell);
            el.textContent = out;
            h = el.offsetHeight;
            
            const result = wantLayout ? { text: out, height: Math.min(h, maxH) } : out;
            // ✅ 优化：存入缓存
            this._addToTruncateCache(cacheKey, result);
            return result;
        } catch (e) {
            return wantLayout ? { text, height: 0 } : text;
        }
    }
    
    /**
     * ✅ 优化：安全截断字符串（避免破坏 Emoji/代理对）
     */
    _safeSlice(text, end) {
        if (end >= text.length) return text;
        if (end <= 0) return '';
        
        // 检查是否在代理对中间截断（Emoji 等多字节字符）
        const charCode = text.charCodeAt(end - 1);
        
        // 高代理对范围 0xD800-0xDBFF
        if (charCode >= 0xD800 && charCode <= 0xDBFF) {
            // 向前退一位，避免截断代理对
            return text.slice(0, end - 1);
        }
        
        return text.slice(0, end);
    }
    
    /**
     * ✅ 优化：添加到截断缓存（LRU 策略，限制大小）
     */
    _addToTruncateCache(key, value) {
        const MAX_CACHE_SIZE = 100;
        
        // 如果缓存已满，删除最旧的条目（Map 的第一个）
        if (this.truncateCache.size >= MAX_CACHE_SIZE) {
            const firstKey = this.truncateCache.keys().next().value;
            this.truncateCache.delete(firstKey);
        }
        
        this.truncateCache.set(key, value);
    }

    scheduleScrollSync() {
        if (this.scrollRafId !== null) return;
        this.scrollRafId = requestAnimationFrame(() => {
            this.scrollRafId = null;
            
            // 节流：最多每秒重算一次节点位置，避免每帧触发强制重排
            const now = Date.now();
            if (now - (this._lastRecalcTime || 0) >= 1000) {
                this._lastRecalcTime = now;
                this._recalcMarkerPositions();
            }
            
            // Sync long-canvas scroll and virtualized dots before computing active
            this.syncPinNavigationState();
            this.syncTimelineTrackToMain();
            this.updateVirtualRangeAndRender();
            this.computeActiveByScroll();
            this._maybeApplyPendingAutoBottomJumpPin();
            this._recordScrollSnapshot();
        });
    }

    /**
     * ✅ 获取"干净"的滚动区域尺寸（不包含我们添加的空白元素）
     * @returns {{ scrollHeight: number, clientHeight: number, maxScrollTop: number }}
     */
    _getCleanScrollMetrics() {
        if (!this.scrollContainer) {
            return { scrollHeight: 0, clientHeight: 0, maxScrollTop: 0 };
        }
        
        const clientHeight = this.scrollContainer.clientHeight;
        // 减去 padding 元素高度
        const paddingEl = this.conversationContainer?.querySelector('.ait-scroll-padding');
        const actualPadding = paddingEl ? paddingEl.offsetHeight : 0;
        const cleanScrollHeight = this.scrollContainer.scrollHeight - actualPadding;
        const cleanMaxScrollTop = Math.max(cleanScrollHeight - clientHeight, 0);
        
        return { scrollHeight: cleanScrollHeight, clientHeight, maxScrollTop: cleanMaxScrollTop };
    }
    
    /**
     * 重新计算节点位置（offsetTop, visualN），不重建节点
     */
    _recalcMarkerPositions() {
        if (!this.scrollContainer || this.markers.length === 0) return;
        if (this._apiTimelineMode) {
            this.markers.forEach(marker => {
                const mounted = marker.element?.isConnected && this.adapter.isTimelineTargetReady?.(marker.element) !== false;
                marker.offsetTop = mounted ? this._getMessageContentTop(marker.element) : null;
                marker.offsetBottom = mounted ? marker.offsetTop + this._getMessageHeight(marker.element) : null;
            });
            return;
        }
        
        // DOM 引用失效时触发完整重算
        const hasInvalidElement = this.markers.some(m => !m.element?.isConnected);
        if (hasInvalidElement) {
            if (!this._pendingDomRefresh) {
                this._pendingDomRefresh = true;
                requestAnimationFrame(() => {
                    this._pendingDomRefresh = false;
                    this.recalculateAndRenderMarkers();
                });
            }
            return;
        }
        
        const getOffsetTop = element => this._getMessageContentTop(element);
        
        const nodeOffsets = this.markers.map(m => getOffsetTop(m.element, this.scrollContainer));
        const firstOffsetTop = nodeOffsets[0];
        const lastOffsetTop = nodeOffsets[nodeOffsets.length - 1];
        let contentSpan = lastOffsetTop - firstOffsetTop;
        if (contentSpan <= 0) contentSpan = 1;
        this.firstUserTurnOffset = firstOffsetTop;
        this.contentSpanPx = contentSpan;
        
        let visualNChanged = false;
        this.markers.forEach((m, index) => {
            m.offsetTop = nodeOffsets[index];
            
            const nodeHeight = this._getMessageHeight(m.element);
            m.offsetBottom = m.offsetTop + nodeHeight;
            
            // visualN: 位置比例 0~1
            const offsetFromStart = m.offsetTop - firstOffsetTop;
            let newVisualN = offsetFromStart / contentSpan;
            newVisualN = Math.round(Math.max(0, Math.min(1, newVisualN)) * 1000000) / 1000000;
            
            if (Math.abs(newVisualN - (m.visualN || 0)) > 0.000001) {
                visualNChanged = true;
            }
            m.visualN = newVisualN;
        });
        
        if (visualNChanged) {
            this.updateTimelineGeometry();
        }
    }

    /**
     * 根据滚动位置计算当前激活节点
     * 激活最后一个 (offsetTop - 提前量) <= scrollTop 的节点
     */
    computeActiveByScroll() {
        if (!this.scrollContainer || this.markers.length === 0) return;
        
        const isReverseScroll = typeof this.adapter.isReverseScroll === 'function' && this.adapter.isReverseScroll();
        
        let activeId = this.markers[0].id;
        
        if (this._apiTimelineMode) {
            const loaded = this.markers.filter(marker => marker.element?.isConnected
                && this.adapter.isTimelineTargetReady?.(marker.element) !== false);
            const threshold = this._getScrollViewportTop() + this.ACTIVATE_AHEAD;
            activeId = loaded[0]?.id || this.activeTurnId || activeId;
            for (const marker of loaded) {
                if (this._getMessageRect(marker.element).top > threshold) break;
                activeId = marker.id;
            }
            const { maxScrollTop, clientHeight } = this._getCleanScrollMetrics();
            const scrollTop = this._getScrollTop();
            if (clientHeight > 0 && maxScrollTop > 0 && maxScrollTop - scrollTop <= 1) {
                activeId = this.markers[this.markers.length - 1].id;
            }
        } else if (isReverseScroll) {
            // 反向滚动：实时计算位置
            const containerTop = this.scrollContainer.getBoundingClientRect().top;
            const activateThreshold = containerTop + this.ACTIVATE_AHEAD;
            
            for (let i = this.markers.length - 1; i >= 0; i--) {
                const m = this.markers[i];
                if (!m.element) continue;
                if (this._getMessageRect(m.element).top <= activateThreshold) {
                    activeId = m.id;
                    break;
                }
            }
        } else {
            // 正常滚动：使用缓存的 offsetTop
            const scrollTop = this.scrollContainer.scrollTop;
            for (let i = 0; i < this.markers.length; i++) {
                const m = this.markers[i];
                if ((m.offsetTop - this.ACTIVATE_AHEAD) <= scrollTop) {
                    activeId = m.id;
                } else {
                    break;
                }
            }
            const { maxScrollTop, clientHeight } = this._getCleanScrollMetrics();
            if (clientHeight > 0 && maxScrollTop > 0 && maxScrollTop - scrollTop <= 1) {
                activeId = this.markers[this.markers.length - 1].id;
            }
        }
        
        // 更新激活状态（防抖）
        if (this.activeTurnId !== activeId) {
            const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            const since = now - this.lastActiveChangeTime;
            if (since < TIMELINE_CONFIG.MIN_ACTIVE_CHANGE_INTERVAL) {
                this.pendingActiveId = activeId;
                if (!this.activeChangeTimer) {
                    const delay = Math.max(TIMELINE_CONFIG.MIN_ACTIVE_CHANGE_INTERVAL - since, 0);
                    this.activeChangeTimer = setTimeout(() => {
                        this.activeChangeTimer = null;
                        if (this.pendingActiveId && this.pendingActiveId !== this.activeTurnId) {
                            const previousId = this.activeTurnId;
                            this.activeTurnId = this.pendingActiveId;
                            this.updateActiveDotUI();
                            this.lastActiveChangeTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
                            // ✅ 对外派发激活节点变化事件
                            this._emitActiveChange(previousId, this.activeTurnId);
                        }
                        this.pendingActiveId = null;
                    }, delay);
                }
            } else {
                const previousId = this.activeTurnId;
                this.activeTurnId = activeId;
                this.updateActiveDotUI();
                this.lastActiveChangeTime = now;
                // ✅ 对外派发激活节点变化事件
                this._emitActiveChange(previousId, activeId);
            }
        }
    }
    
    /**
     * ✅ 对外派发激活节点变化事件
     * @param {string} previousId - 变化前的激活节点 ID
     * @param {string} currentId - 当前激活的节点 ID
     */
    _emitActiveChange(previousId, currentId) {
        // 查找当前和之前激活节点的索引
        const currentIndex = this.markers.findIndex(m => m.id === currentId);
        const previousIndex = previousId ? this.markers.findIndex(m => m.id === previousId) : -1;
        const totalCount = this.markers.length;
        const isFirst = currentIndex === 0;
        const isLast = currentIndex === totalCount - 1;
        
        // 滚动方向：1=向下（index增加），-1=向上（index减少），0=初始化
        const direction = previousIndex === -1 ? 0 : (currentIndex > previousIndex ? 1 : -1);
        
        // ✅ previousIndex 无效时不对外派发
        if (previousIndex === -1) {
            return;
        }
        
        // ✅ 存储最新的激活状态，外部可通过 window.timelineManager.lastActiveChange 获取
        this.lastActiveChange = {
            currentIndex,
            totalCount,
            isFirst,
            isLast,
            direction,
            timestamp: Date.now()
        };
        
        try {
            // console.log('[Timeline] 📢 timeline:activeChange detail:', {
            //     currentIndex,
            //     previousIndex,
            //     totalCount,
            //     isFirst,
            //     isLast,
            //     direction
            // });
            window.dispatchEvent(new CustomEvent('timeline:activeChange', {
                detail: {
                    currentIndex,       // 当前选中节点索引（0-based）
                    previousIndex,      // 之前选中节点索引（-1 表示初始化）
                    totalCount,         // 当前节点总数
                    isFirst,            // 是否是第一个节点（顶部）
                    isLast,             // 是否是最后一个节点（底部）
                    direction           // 滚动方向：1=向下，-1=向上，0=初始化
                }
            }));
        } catch (e) {
            // 静默处理事件派发失败
        }
    }

    waitForElement(selector) {
        return new Promise((resolve) => {
            const element = document.querySelector(selector);
            if (element) return resolve(element);
            const observer = new MutationObserver(() => {
                const el = document.querySelector(selector);
                if (el) {
                    try { observer.disconnect(); } catch {}
                    resolve(el);
                }
            });
            try { observer.observe(document.body, { childList: true, subtree: true }); } catch {}
            // Guard against long-lived observers on wrong pages
            setTimeout(() => { TimelineUtils.disconnectObserverSafe(observer); resolve(null); }, TIMELINE_CONFIG.OBSERVER_TIMEOUT);
        });
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._markerNavigationController?.abort();
        this.cancelScrollNavigation();
        try { this.flushScrollPositionSave(); } catch {}
        this._folderManagerInitTimer = TimelineUtils.clearTimerSafe(this._folderManagerInitTimer);
        this._initialRenderTimer = TimelineUtils.clearTimerSafe(this._initialRenderTimer);
        this._initialSecondRenderTimer = TimelineUtils.clearTimerSafe(this._initialSecondRenderTimer);
        this._initialStarredBtnRaf1 = TimelineUtils.clearRafSafe(this._initialStarredBtnRaf1);
        this._initialStarredBtnRaf2 = TimelineUtils.clearRafSafe(this._initialStarredBtnRaf2);
        this.scrollPositionSaveTimer = TimelineUtils.clearTimerSafe(this.scrollPositionSaveTimer);

        // Disconnect observers
        TimelineUtils.disconnectObserverSafe(this.mutationObserver);
        TimelineUtils.disconnectObserverSafe(this.resizeObserver);
        TimelineUtils.disconnectObserverSafe(this.intersectionObserver);
        
        // 取消 DOMObserverManager 订阅
        if (this._unsubscribeDomCheck) {
            this._unsubscribeDomCheck();
            this._unsubscribeDomCheck = null;
        }
        TimelineUtils.disconnectObserverSafe(this._timelineVisibilityFastObserver);
        TimelineUtils.disconnectObserverSafe(this._timelineVisibilityTargetObserver);
        this._timelineVisibilityFastObserver = null;
        this._timelineVisibilityTargetObserver = null;
        this._timelineVisibilityObservedTargets.clear();
        if (this._timelineVisibilityTimer) {
            clearTimeout(this._timelineVisibilityTimer);
            this._timelineVisibilityTimer = null;
        }
        if (this._unsubscribeTheme) {
            this._unsubscribeTheme();
            this._unsubscribeTheme = null;
        }
        if (this._unsubscribeCapturedChatsData) {
            this._unsubscribeCapturedChatsData();
            this._unsubscribeCapturedChatsData = null;
        }
        
        // ✅ 清理健康检查定时器
        if (this.healthCheckInterval) {
            clearInterval(this.healthCheckInterval);
            this.healthCheckInterval = null;
        }
        
        // ✅ 清理节点上的时间标签
        this.cleanupNodeTimeLabels();
        
        // ✅ 销毁时间记录器（解耦模块）
        if (typeof destroyChatTimeRecorder === 'function') {
            destroyChatTimeRecorder();
        }

        this.visibleUserTurns.clear();
        
        // ✅ 优化：清理媒体查询监听器
        if (this.mediaQuery && this.mediaQueryHandler) {
            try {
                if (this.mediaQuery.removeEventListener) {
                    this.mediaQuery.removeEventListener('change', this.mediaQueryHandler);
                } else {
                    this.mediaQuery.removeListener(this.mediaQueryHandler);
                }
            } catch {}
        }
        
        // Remove event listeners
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'click', this.onTimelineBarClick);
        // ✅ 清理键盘导航监听器
        TimelineUtils.removeEventListenerSafe(document, 'keydown', this.onKeyDown);
        // ✅ 正确清理存储监听器（使用 StorageAdapter）
        try {
            if (this.onStorage) {
                StorageAdapter.removeChangeListener(this.onStorage);
            }
        } catch {}
        // ✅ 清理长按相关的事件监听器
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'mousedown', this.startLongPress);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'touchstart', this.startLongPress);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'mousemove', this.checkLongPressMove);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'touchmove', this.checkLongPressMove);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'mouseup', this.cancelLongPress);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'mouseleave', this.cancelLongPress);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'touchend', this.cancelLongPress);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'touchcancel', this.cancelLongPress);
        TimelineUtils.removeEventListenerSafe(this.scrollContainer, 'scroll', this.onScroll, { passive: true });
        TimelineUtils.removeEventListenerSafe(window, 'pagehide', this.onPageHide);
        TimelineUtils.removeEventListenerSafe(window, 'beforeunload', this.onBeforeUnload);
        TimelineUtils.removeEventListenerSafe(document, 'visibilitychange', this.onVisibilityChange);
        TimelineUtils.removeEventListenerSafe(document, 'click', this.onPotentialSendClick, true);
        TimelineUtils.removeEventListenerSafe(document, 'keydown', this.onPotentialSendKeyDown, true);
        TimelineUtils.removeEventListenerSafe(document, 'pointerdown', this.onPotentialSendPointerDown, true);
        TimelineUtils.removeEventListenerSafe(document, 'submit', this.onPotentialSendSubmit, true);
        TimelineUtils.removeEventListenerSafe(document, 'wheel', this.onUserScrollIntent, true);
        TimelineUtils.removeEventListenerSafe(document, 'touchmove', this.onUserScrollIntent, true);
        TimelineUtils.removeEventListenerSafe(document, 'keydown', this.onUserScrollIntent, true);
        TimelineUtils.removeEventListenerSafe(document, 'pointerdown', this.onUserScrollIntent, true);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'mouseover', this.onTimelineBarOver);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'mouseout', this.onTimelineBarOut);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'focusin', this.onTimelineBarFocusIn);
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'focusout', this.onTimelineBarFocusOut);
        // ✅ 注意：不再需要清理 tooltip 事件监听器（因为 tooltip 不由 Timeline 创建）
        TimelineUtils.removeEventListenerSafe(this.ui.timelineBar, 'wheel', this.onTimelineWheel);
        TimelineUtils.removeEventListenerSafe(window, 'resize', this.onWindowResize);
        TimelineUtils.removeEventListenerSafe(window.visualViewport, 'resize', this.onVisualViewportResize);
        TimelineUtils.removeEventListenerSafe(document, 'change', this.onAutoSendImageUploadChange, true);
        TimelineUtils.removeEventListenerSafe(document, 'paste', this.onAutoSendImageUploadCandidate, true);
        TimelineUtils.removeEventListenerSafe(document, 'drop', this.onAutoSendImageUploadCandidate, true);
        TimelineUtils.removeEventListenerSafe(this.ui.autoSendImageUploadToggle, 'click', this.onAutoSendImageUploadsToggleClick);
        TimelineUtils.removeEventListenerSafe(this.ui.autoSendImageUploadToggle, 'mouseenter', this.onAutoSendImageUploadsToggleMouseEnter);
        TimelineUtils.removeEventListenerSafe(this.ui.autoSendImageUploadToggle, 'mouseleave', this.onAutoSendImageUploadsToggleMouseLeave);
        
        // Clear timers and RAF
        this.scrollRafId = TimelineUtils.clearRafSafe(this.scrollRafId);
        this.activeChangeTimer = TimelineUtils.clearTimerSafe(this.activeChangeTimer);
        // ✅ 移除：tooltipHideTimer 由 GlobalTooltipManager 管理
        this.tooltipUpdateDebounceTimer = TimelineUtils.clearTimerSafe(this.tooltipUpdateDebounceTimer);
        this.resizeIdleTimer = TimelineUtils.clearTimerSafe(this.resizeIdleTimer);
        this.resizeIdleRICId = TimelineUtils.clearIdleCallbackSafe(this.resizeIdleRICId);
        // ✅ 移除：longPressTimer 已删除
        this.zeroTurnsTimer = TimelineUtils.clearTimerSafe(this.zeroTurnsTimer);
        this.debouncedRecalculateAndRender.cancel?.();
        this.clearAutoSendImageUploadPending();
        this._clearAutoBottomJumpFlashCandidate();
        this.showRafId = TimelineUtils.clearRafSafe(this.showRafId);
        
        // Remove DOM elements
        TimelineUtils.removeElementSafe(this.ui.timelineBar);
        // ✅ 注意：不再清理 tooltip（由 GlobalTooltipManager 管理）
        TimelineUtils.removeElementSafe(this.measureEl);
        
        // ✅ 修复：清理收藏按钮
        TimelineUtils.removeElementSafe(this.ui.starredBtn);
        
        // ✅ 清理临时 Pin 按钮
        TimelineUtils.removeElementSafe(this.ui.tempPinBtn);

        // ✅ 清理上传图片自动发送开关
        TimelineUtils.removeElementSafe(this.ui.autoSendImageUploadToggle);
        
        // ✅ 清理切换按钮
        TimelineUtils.removeElementSafe(this.ui.toggleBtn);
        
        // ✅ 清理底部空白元素。切换会话时旧容器可能仍留在 DOM 中，必须全局清理残留。
        this.cleanupScrollPadding();
        
        // Clear references
        this.ui = { timelineBar: null, track: null, trackContent: null, tempPinBtn: null, autoSendImageUploadToggle: null };
        this.markers = [];
        this.activeTurnId = null;
        this.scrollContainer = null;
        this.conversationContainer = null;
        this.onTimelineBarClick = null;
        this.onTimelineBarOver = null;
        this.onTimelineBarOut = null;
        this.onTimelineBarFocusIn = null;
        this.onTimelineBarFocusOut = null;
        // ✅ 移除：tooltip hover 事件由 GlobalTooltipManager 管理
        this.onScroll = null;
        this.onWindowResize = null;
        this.onVisualViewportResize = null;
        this.onPageHide = null;
        this.onBeforeUnload = null;
        this.onVisibilityChange = null;
        this.onPotentialSendClick = null;
        this.onPotentialSendKeyDown = null;
        this.onPotentialSendPointerDown = null;
        this.onPotentialSendSubmit = null;
        this.onUserScrollIntent = null;
        this.onAutoSendImageUploadChange = null;
        this.onAutoSendImageUploadCandidate = null;
        this.onAutoSendImageUploadsToggleClick = null;
        this.onAutoSendImageUploadsToggleMouseEnter = null;
        this.onAutoSendImageUploadsToggleMouseLeave = null;
        // ✅ 清理长按相关的引用
        this.startLongPress = this.checkLongPressMove = this.cancelLongPress = null;
        // ✅ 清理键盘导航引用
        this.onKeyDown = null;
        this.pendingActiveId = null;
        this.temporaryPin = null;
        this.pendingAutoBottomJump = null;
        this._pendingMessageSendSnapshot = null;
        this._pendingAutoSendImageUpload = null;
    }

    // --- Star/Highlight helpers ---
    async loadStars() {
        this.starred.clear();
        this.starredIndexes.clear();
        try {
            // 使用完整 URL（去掉协议）筛选当前页面的收藏
            const url = location.href.replace(/^https?:\/\//, '');
            
            // 使用 StarStorageManager 获取当前 URL 的收藏
            const items = await StarStorageManager.getByUrl(url);
            
            // ✅ 提取 nodeId/index（支持字符串和数字）
            items.forEach(item => {
                // 优先使用 nodeId，其次 index
                const nodeKey = item.nodeId !== undefined ? item.nodeId : item.index;
                if (nodeKey !== undefined && nodeKey !== '' && !Number.isNaN(nodeKey)) {
                    this.starredIndexes.add(nodeKey);
                }
            });
        } catch (e) {
            // Silently fail
        }
    }
    
    /**
     * ✅ 加载标记数据（与loadStars类似）
     */
    async loadPins() {
        this.pendingAutoBottomJump = null;
        this._clearAutoBottomJumpFlashCandidate();
        this.temporaryPin = null;
        this.pinned.clear();
        this.pinnedIndexes.clear();
        this.markers?.forEach(marker => {
            marker.pinned = false;
            this.updatePinIcon(marker);
        });
        this.renderPinMarkers();
    }

    /**
     * ✅ 加载箭头键导航功能状态
     */
    async loadArrowKeysNavigationState() {
        try {
            const result = await chrome.storage.local.get('arrowKeysNavigationEnabled');
            // 默认开启（!== false）
            this.arrowKeysNavigationEnabled = result.arrowKeysNavigationEnabled !== false;
        } catch (e) {
            console.error('[Timeline] Failed to load arrow keys navigation state:', e);
            // 读取失败，默认开启
            this.arrowKeysNavigationEnabled = true;
        }
    }

    /**
     * ✅ 加载平台设置
     */
    async loadPlatformSettings() {
        try {
            const result = await chrome.storage.local.get('timelinePlatformSettings');
            this.platformSettings = result.timelinePlatformSettings || {};
        } catch (e) {
            console.error('[Timeline] Failed to load platform settings:', e);
            this.platformSettings = {};
        }
    }

    /**
     * ✅ 加载时间轴激活节点颜色设置
     */
    async loadTimelineActiveColorSettings() {
        try {
            const result = await chrome.storage.local.get('timelineActiveColorByPlatform');
            this.timelineActiveColorByPlatform = result.timelineActiveColorByPlatform || {};
        } catch (e) {
            console.error('[Timeline] Failed to load active color settings:', e);
            this.timelineActiveColorByPlatform = {};
        }
    }

    /**
     * ✅ 应用当前平台的时间轴激活节点颜色
     */
    applyTimelineActiveColor() {
        if (!this.ui.timelineBar) return;

        const platformId = this._currentPlatform?.id || 'default';
        const color = resolveTimelineActiveColor(platformId, this.timelineActiveColorByPlatform);
        this.ui.timelineBar.style.setProperty('--ait-timeline-dot-active-color', color);
    }

    resolveTimelineBarBackground(backgroundConfig) {
        if (!backgroundConfig) return '';
        if (typeof backgroundConfig === 'string') return backgroundConfig.trim();
        if (typeof backgroundConfig === 'object') {
            const isDark = document.documentElement?.getAttribute?.('data-timeline-theme') === 'dark';
            const candidate = isDark
                ? (backgroundConfig.dark || backgroundConfig.light)
                : (backgroundConfig.light || backgroundConfig.dark);
            return typeof candidate === 'string' ? candidate.trim() : '';
        }
        return '';
    }

    applyTimelineBarBackground() {
        if (!this.ui.timelineBar) return;
        const background = this.resolveTimelineBarBackground(this.adapter.getTimelineBarBackground?.());
        if (background) {
            this.ui.timelineBar.style.setProperty?.('--timeline-bar-bg', background);
        } else {
            this.ui.timelineBar.style.removeProperty?.('--timeline-bar-bg');
        }
    }

    applyTimelineZIndex() {
        if (!this.ui.wrapper) return;
        const zIndex = this.adapter.getTimelineZIndex?.();
        if (zIndex !== null && zIndex !== undefined && zIndex !== '') {
            this.ui.wrapper.style.zIndex = String(zIndex);
        } else {
            this.ui.wrapper.style.removeProperty?.('z-index');
        }
    }

    /**
     * ✅ 清理节点上的时间标签（移除 data-ait-time 属性，::before 自动消失）
     */
    cleanupNodeTimeLabels() {
        document.querySelectorAll('[data-ait-time]').forEach(el => {
            el.removeAttribute('data-ait-time');
        });
    }

    /**
     * ✅ 检查当前平台是否启用箭头键导航
     */
    isPlatformEnabled() {
        try {
            // 获取当前平台信息
            const platform = this._currentPlatform;
            if (!platform) return true; // 未知平台，默认启用
            
            // ✅ 首先检查平台是否支持时间轴功能
            if (platform.features?.timeline !== true) {
                return false; // 平台不支持该功能
            }
            
            // 从缓存中检查（默认启用）
            return this.platformSettings[platform.id] !== false;
        } catch (e) {
            return true; // 出错默认启用
        }
    }

    /**
     * ✅ 截断文本到指定长度，超出添加 "..."
     * 
     * 用途：
     * 用于收藏和标记功能，限制保存的文本长度，保持 UI 整洁。
     * 
     * @param {string} text - 原始文本
     * @param {number} maxLength - 最大长度（默认100字符）
     * @returns {string} 截断后的文本
     * 
     * @example
     * truncateText('Hello World', 100) // "Hello World"（不超长，原样返回）
     * truncateText('这是一段很长的文本内容需要被截断', 10)   // "这是一段很长的文..."（前10个字符 + "..."）
     */
    truncateText(text, maxLength = 100) {
        if (!text) return '';
        if (text.length <= maxLength) return text;
        return text.substring(0, maxLength) + '...';
    }

    async saveStarItem(index, question) {
        try {
            const urlWithoutProtocol = location.href.replace(/^https?:\/\//, '');
            const key = `chatTimelineStar:${urlWithoutProtocol}:${index}`;
            // ✅ 限制收藏文字长度为前100个字符
            const truncatedQuestion = this.truncateText(question, 100);
            const value = { 
                key,
                url: location.href,
                urlWithoutProtocol: urlWithoutProtocol,
                index: index,
                question: truncatedQuestion,
                timestamp: Date.now()
            };
            await StarStorageManager.add(value);
        } catch (e) {
            // Silently fail
        }
    }
    
    /**
     * ✅ 保存收藏项（带文件夹）
     * @param {string|number} nodeKey - nodeId（字符串，如 Gemini）或 index（数字）
     * @param {string} question - 收藏的问题文本
     * @param {string|null} folderId - 文件夹 ID
     */
    async saveStarItemWithFolder(nodeKey, question, folderId = null) {
        try {
            const urlWithoutProtocol = location.href.replace(/^https?:\/\//, '');
            const key = `chatTimelineStar:${urlWithoutProtocol}:${nodeKey}`;
            // ✅ 限制收藏文字长度为前100个字符
            const truncatedQuestion = this.truncateText(question, 100);
            const value = { 
                key,
                url: location.href,
                urlWithoutProtocol: urlWithoutProtocol,
                // ✅ 根据 nodeKey 类型决定存储字段
                // 字符串：使用 nodeId 字段（Gemini 等）
                // 数字：使用 index 字段（其他网站，兼容旧数据）
                ...(typeof nodeKey === 'string' ? { nodeId: nodeKey } : { index: nodeKey }),
                question: truncatedQuestion,
                timestamp: Date.now(),
                folderId: folderId || null
            };
            await StarStorageManager.add(value);
        } catch (e) {
            // Silently fail
        }
    }
    
    // ✅ 从 URL 获取网站信息
    getSiteInfoFromUrl(url) {
        try {
            // 提取域名
            let hostname = url;
            if (url.startsWith('http://') || url.startsWith('https://')) {
                hostname = new URL(url).hostname;
            } else {
                // 如果是 url without protocol，取第一个 / 之前的部分
                hostname = url.split('/')[0];
            }
            
            // 遍历映射字典，查找匹配的域名
            for (const [domain, info] of Object.entries(this.siteNameMap)) {
                if (hostname.includes(domain)) {
                    return info;
                }
            }
            
            // 如果没有匹配，返回域名的主要部分
            const parts = hostname.split('.');
            if (parts.length >= 2) {
                return { 
                    name: parts[parts.length - 2],
                    logo: null
                };
            }
            return { name: '未知网站', logo: null };
        } catch {
            return { name: '未知网站', logo: null };
        }
    }
    
    // ✅ 从 URL 获取网站名称
    getSiteNameFromUrl(url) {
        return this.getSiteInfoFromUrl(url).name;
    }
    
    async removeStarItem(nodeKey) {
        try {
            const url = location.href.replace(/^https?:\/\//, '');
            const key = `chatTimelineStar:${url}:${nodeKey}`;
            await StarStorageManager.remove(key);
        } catch (e) {
            // Silently fail
        }
    }

    async toggleStar(turnId) {
        const id = String(turnId || '');
        if (!id) return { success: false, action: null };
        
        const m = this.markerMap.get(id);
        if (!m) return { success: false, action: null };
        
        // ✅ 检查是否是 useStableNodeId 平台但还没有真正的 ID
        // 临时 ID 格式：平台名-小数字（如 doubao-0），真实 ID 的数字部分远大于 1000
        const features = this._currentPlatform?.features;
        if (features?.useStableNodeId === true) {
            const tempMatch = id.match(/-(\d+)$/);
            const isTempId = tempMatch && parseInt(tempMatch[1], 10) < 1000;
            if (isTempId) {
                if (window.globalToastManager) {
                    window.globalToastManager.info(chrome.i18n.getMessage('pleaseWait') || '请稍等，节点ID正在加载...');
                }
                return { success: false, action: null };
            }
        }
        
        // ✅ 使用 adapter 提取稳定的 nodeId（可能是字符串或数字）
        // Gemini: 父元素 id（字符串如 'r_abc123'）
        // 其他网站: 数组索引（数字如 0, 1, 2）
        const nodeId = this.adapter.extractIndexFromTurnId?.(id);
        if (nodeId === null || nodeId === undefined) {
            // Fallback: 使用数组索引
            const index = this.markers.indexOf(m);
            if (index === -1) return { success: false, action: null };
        }
        
        // 最终使用的存储 key（nodeId 或 fallback 到数组索引）
        const storageKey = (nodeId !== null && nodeId !== undefined) 
            ? nodeId 
            : this.markers.indexOf(m);
        
        // 切换收藏状态
        if (this.starred.has(id)) {
            // 取消收藏
            this.starred.delete(id);
            this.starredIndexes.delete(storageKey);
            await this.removeStarItem(storageKey);
            
            // ✅ 兼容性修复：如果 storageKey 是字符串（nodeId），
            // 还需要尝试清理可能存在的旧数据（数字索引）
            // 防止旧数据导致状态复活
            if (typeof storageKey !== 'number') {
                const index = this.markers.indexOf(m);
                if (index !== -1) {
                    this.starredIndexes.delete(index);
                    await this.removeStarItem(index);
                }
            }
            
            m.starred = false;
            
            // ✅ 更新圆点样式
            if (m.dotElement) {
                try {
                    m.dotElement.classList.remove('starred');
                    this._updateTooltipStarIfVisible(m.dotElement, id);
                } catch {}
            }
            
            this.updateStarredBtnVisibility();
            return { success: true, action: 'unstar' };
        } else {
            // 添加收藏 - 显示弹窗输入主题和选择文件夹
            if (!window.starInputModal) {
                console.error('[TimelineManager] starInputModal not available');
                return { success: false, action: null };
            }
            
            const result = await window.starInputModal.show({
                title: chrome.i18n.getMessage('zmvkpx'),
                defaultValue: m.summary,
                placeholder: chrome.i18n.getMessage('zmxvkp'),
                folderManager: this.folderManager,
                defaultFolderId: null
            });
            
            if (!result) {
                // 用户取消了
                return { success: false, action: 'cancelled' };
            }
            
            this.starred.add(id);
            this.starredIndexes.add(storageKey);
            // ✅ 使用 nodeId 或数组索引保存
            this.saveStarItemWithFolder(storageKey, result.value, result.folderId);
            
            m.starred = true;
            
            // ✅ 更新圆点样式
            if (m.dotElement) {
                try {
                    m.dotElement.classList.add('starred');
                    this._updateTooltipStarIfVisible(m.dotElement, id);
                } catch {}
            }
            
            this.updateStarredBtnVisibility();
            return { success: true, action: 'star' };
        }
    }
    
    // 获取所有收藏的消息（所有网站的收藏，不限于当前网站）
    async getStarredMessages() {
        const starredMessages = [];
        try {
            // ✅ 使用 StarStorageManager 获取所有网站的收藏（跨网站共享）
            const items = await StarStorageManager.getAll();
            
            // ✅ 辅助函数：解析 nodeKey（支持字符串和数字）
            const parseNodeKey = (keyPart) => {
                if (keyPart === undefined || keyPart === '') return null;
                const parsed = parseInt(keyPart, 10);
                return (String(parsed) === keyPart) ? parsed : keyPart;
            };
            
            items.forEach(data => {
                try {
                    // ✅ 兼容逻辑：优先使用 data 中的字段，缺失则从 data.key 解析
                    let urlWithoutProtocol = data.urlWithoutProtocol;
                    let nodeKey = data.nodeId !== undefined ? data.nodeId : data.index;
                    
                    // 如果字段缺失，从 data.key 中解析（格式：chatTimelineStar:url:nodeKey）
                    if (!urlWithoutProtocol || nodeKey === undefined) {
                        const key = data.key || '';
                        const keyWithoutPrefix = key.replace('chatTimelineStar:', '');
                        const lastColonIndex = keyWithoutPrefix.lastIndexOf(':');
                        
                        if (lastColonIndex !== -1) {
                            if (!urlWithoutProtocol) {
                                urlWithoutProtocol = keyWithoutPrefix.substring(0, lastColonIndex);
                            }
                            if (nodeKey === undefined) {
                                const nodeKeyStr = keyWithoutPrefix.substring(lastColonIndex + 1);
                                nodeKey = parseNodeKey(nodeKeyStr);
                            }
                        }
                    }
                    
                    // 确保 urlWithoutProtocol 有值
                    urlWithoutProtocol = urlWithoutProtocol || '';
                    const fullUrl = data.url || `https://${urlWithoutProtocol}`;
                    
                    // ✅ 处理整个聊天收藏（nodeKey = -1）和普通问题收藏
                    if (nodeKey === -1) {
                        // 整个聊天的收藏
                        const siteInfo = this.getSiteInfoFromUrl(fullUrl);
                        starredMessages.push({
                            index: -1,
                            nodeId: -1,
                            question: data.question || '整个对话',
                            url: fullUrl,
                            urlWithoutProtocol: urlWithoutProtocol,
                            siteName: siteInfo.name,
                            timestamp: data.timestamp || 0,
                            isCurrentPage: urlWithoutProtocol === location.href.replace(/^https?:\/\//, ''),
                        });
                    } else if (nodeKey !== null && nodeKey !== undefined && (typeof nodeKey === 'string' || (typeof nodeKey === 'number' && nodeKey >= 0))) {
                        // 普通问题的收藏（nodeKey 可以是字符串或非负数字）
                        const siteInfo = this.getSiteInfoFromUrl(fullUrl);
                        starredMessages.push({
                            index: nodeKey,  // 兼容旧代码
                            nodeId: nodeKey, // 新字段
                            question: data.question || '',
                            url: fullUrl,
                            urlWithoutProtocol: urlWithoutProtocol,
                            siteName: siteInfo.name,
                            timestamp: data.timestamp || 0,
                            isCurrentPage: urlWithoutProtocol === location.href.replace(/^https?:\/\//, ''),
                        });
                    }
                } catch (e) {
                    // 忽略解析错误的条目
                }
            });
        } catch (e) {
            // Silently fail
        }
        
        // 按时间倒序排序（最新的在前）
        return starredMessages.sort((a, b) => b.timestamp - a.timestamp);
    }
    
    // ✅ 复制文本到剪贴板并显示反馈
    async copyToClipboard(text, targetElement) {
        try {
            // 使用现代 Clipboard API
            await navigator.clipboard.writeText(text);
            
            // 显示复制成功提示
            this.showCopyFeedback(targetElement);
        } catch (err) {
            // 降级方案：使用传统方法
            try {
                const textarea = document.createElement('textarea');
                textarea.value = text;
                textarea.style.position = 'fixed';
                textarea.style.left = '-9999px';
                textarea.style.top = '0';
                document.body.appendChild(textarea);
                textarea.select();
                document.execCommand('copy');
                document.body.removeChild(textarea);
                
                // 显示复制成功提示
                this.showCopyFeedback(targetElement);
            } catch (e) {
                console.error('复制失败:', e);
            }
        }
    }
    
    // ✅ 显示复制成功的反馈提示（使用全局 Toast 管理器）
    showCopyFeedback(targetElement) {
        window.globalToastManager.success(
            chrome.i18n.getMessage('xpzmvk'),
            targetElement
        );
    }
    
    // ✅ 显示错误提示（使用全局 Toast 管理器）
    showErrorToast(message, targetElement) {
        window.globalToastManager?.error(message, targetElement);
    }
    
    // ✅ 检查是否有收藏数据
    async hasStarredData() {
        try {
            const items = await StarStorageManager.getAll();
            return items.length > 0;
        } catch (e) {
            return false;
        }
    }
    
    // ✅ 更新收藏按钮显示状态
    async updateStarredBtnVisibility() {
        if (!this.ui.starredBtn) return;

        // 隐藏收藏按钮（功能已合并到提问列表中）
        this.ui.starredBtn.style.display = 'none';

        // 同步显示临时 Pin 按钮
        if (this.ui.tempPinBtn && this.getTimelineFeatures()?.timeline_tooltipActions === true) {
            this.ui.tempPinBtn.style.display = 'flex';
            this.updateTempPinButtonState();
        }
        
        // 根据是否有收藏数据来设置不同的颜色状态
        const hasData = await this.hasStarredData();
        if (hasData) {
            // 有收藏记录：移除灰色类，使用橙色
            this.ui.starredBtn.classList.remove('no-starred-data');
        } else {
            // 没有收藏记录：添加灰色类
            this.ui.starredBtn.classList.add('no-starred-data');
        }
    }
    
    // ✅ 设置导航数据（用于跨页面导航）
    async setNavigateData(key, value) {
        try {
            await StorageAdapter.set(`chatTimelineNavigate:${key}`, value);
        } catch (e) {
            // Silently fail
        }
    }
    
    // ✅ 设置导航数据（用于跨网站导航，使用目标URL作为key）
    async setNavigateDataForUrl(targetUrl, index) {
        try {
            // 使用目标URL（去掉协议）作为key
            const urlKey = targetUrl.replace(/^https?:\/\//, '');
            await StorageAdapter.set(`chatTimelineCrossNavigate:${urlKey}`, {
                targetIndex: index,
                timestamp: Date.now(),
                expires: Date.now() + 60000  // 1分钟后过期
            });
        } catch (e) {
            // Silently fail
        }
    }
    
    // ✅ 获取并删除导航数据
    async getNavigateData(key) {
        try {
            const fullKey = `chatTimelineNavigate:${key}`;
            const value = await StorageAdapter.get(fullKey);
            if (value !== undefined) {
                await StorageAdapter.remove(fullKey);
                return value;
            }
        } catch (e) {
            // Silently fail
        }
        return null;
    }
    
    // ✅ 检查跨网站导航数据
    async checkCrossSiteNavigate() {
        try {
            // 使用当前URL查找导航数据
            const currentUrl = location.href.replace(/^https?:\/\//, '');
            const key = `chatTimelineCrossNavigate:${currentUrl}`;
            const data = await StorageAdapter.get(key);
            
            if (data && data.targetIndex !== undefined) {
                // 检查是否过期（1分钟）
                if (data.expires && Date.now() < data.expires) {
                    // 删除数据（只使用一次）
                    await StorageAdapter.remove(key);
                    return data.targetIndex;
                } else {
                    // 过期，删除
                    await StorageAdapter.remove(key);
                }
            }
        } catch (e) {
            // Silently fail
        }
        return null;
    }
    
    escapeHTML(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }
    
    /**
     * ✅ 切换节点的标记状态
     */
    async togglePin(id) {
        if (!id) {
            return false;
        }
        
        const marker = this.markers.find(m => m.id === id);
        if (!marker) {
            return false;
        }
        
        if (this.temporaryPin?.sourceMarkerId === id) {
            this.clearTemporaryPin();
            return true;
        }

        const scrollOffset = this.adapter?.getScrollOffset?.() ?? 0;
        const targetScrollTop = Math.max(0, (marker.offsetTop || 0) - scrollOffset);
        this.setTemporaryPinAtScrollTop(targetScrollTop, id);
        marker.pinned = true;
        this.updatePinIcon(marker);
        return true;
    }
    
    /**
     * ✅ 更新节点的图钉图标显示
     */
    updatePinIcon(marker) {
        // ✅ 简化：只更新 pinned class，图钉在单独的方法中渲染
        if (marker.dotElement) {
            marker.dotElement.classList.toggle('pinned', marker.pinned);
        }
    }
    
    /**
     * ✅ 渲染所有图钉（独立于节点渲染）
     */
    renderPinMarkers() {
        if (!this.ui?.timelineBar || !this.ui?.trackContent) return;

        const flash = this.autoBottomJumpFlash;
        if (flash) {
            const trackY = flash.trackY ?? this.getTemporaryPinTrackY(flash.position);
            flash.element.style.setProperty('--timeline-pin-y', `${trackY}px`);
        }

        const tempPins = this.ui.timelineBar.querySelectorAll('.timeline-pin-marker');
        tempPins.forEach(pin => {
            if (!pin.classList.contains('timeline-pin-marker-flash')) {
                pin.remove();
            }
        });

        if (!this.temporaryPin) return;

        this.temporaryPin.visualN = this.getTemporaryPinVisualN(this.temporaryPin.scrollTop);

        const pinMarker = document.createElement('button');
        pinMarker.className = 'timeline-pin-marker timeline-pin-marker-current';
        pinMarker.type = 'button';
        if (this.temporaryPin.sourceMarkerId) {
            pinMarker.dataset.markerId = this.temporaryPin.sourceMarkerId;
        }
        pinMarker.setAttribute('aria-label', chrome.i18n.getMessage('returnToPinnedAnswer') || 'Return to pinned answer');
        if (this.pinNavigationActive) {
            pinMarker.setAttribute('aria-current', 'location');
        }
        pinMarker.style.setProperty(
            '--timeline-pin-y',
            `${this.getTemporaryPinTrackY(this.temporaryPin)}px`
        );

        pinMarker.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!this.scrollContainer) return;
            const pin = this.temporaryPin;
            this.setPinNavigationActive(true);
            pin.scrollTop = this.restoreScrollAnchor(pin.anchor, pin.scrollTop, scrollTop => {
                pin.scrollTop = scrollTop;
            });
            this.scheduleScrollSync?.();
        });

        this.ui.trackContent.appendChild(pinMarker);
    }

    // ✅ 移除：cancelLongPress 方法已删除，长按收藏功能已移除
}
