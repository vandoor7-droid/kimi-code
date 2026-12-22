import { ErrorCode, PenpalError, WindowMessenger, connect } from 'penpal';
/**
 * 契约单源（2026-09-07 c2fix 波）：方法面/事件面名单。
 *
 * 此前方法表/事件表在四处手工对齐（editor controller return、server.ts 的
 * methods/EVENTS、SDK interface+实例包装+emitInternalEvent 分发链、SDK 测试
 * mock）——漏任何一处都是静默失败（revisionStatusChange 被分发链静默丢弃、
 * getDocxAudit 漏进 mock 名单均实际发生过）。本数组为唯一事实源：
 * - editor `server.ts` 的方法表/EVENTS 由它生成（controller 上同名方法挂接）；
 * - SDK 测试的 REMOTE_METHOD_NAMES 由它派生；
 * - 跨包 parity 断言（SDK 实例键集 / editor controller 键集 / server 挂接键集
 *   三方一致）以此为准。
 * `destroy` 在名单内（server 挂 cleanup；SDK 实例侧有显式 destroy()，不经
 *  callRemote 转发）。
 */
export const DOCK_EMBED_METHODS = [
    'setDocument',
    'getDocxAudit',
    'getDocx',
    'getDockFiles',
    'setEditable',
    'setRenderEngine',
    'setCommentRailVisible',
    'setSidebarVisible',
    'setToolbarVisible',
    'setReviewView',
    'setRevisionReview',
    'getRevisions',
    'setRevisionStatus',
    'setAllRevisionStatus',
    'commitRevisions',
    'clearRevisionStatuses',
    'setTheme',
    'setLocale',
    'fitToScreen',
    'setScale',
    'getCurrentScale',
    'enterAnnotationMode',
    'exitAnnotationMode',
    'getAnnotations',
    'upsertAnnotation',
    'removeAnnotation',
    'clearAnnotations',
    'gotoHighlight',
    'clearHighlight',
    'setQuoteAnnotations',
    'getQuoteAnnotations',
    'removeQuoteAnnotation',
    'clearQuoteAnnotations',
    'locateQuoteAnnotation',
    'destroy',
];
/** 事件面名单（§4 全表——server EVENTS 与 SDK 分发链的同一事实源）。 */
export const DOCK_EMBED_EVENTS = [
    'ready',
    'load',
    'error',
    'annotationChange',
    'reviewViewChange',
    'revisionStatusChange',
    'revisionReviewAction',
    'scaleChange',
    'railVisibilityChange',
    'selectionchange',
    'quoteAnnotationChange',
];
// ---------------------------------------------------------------------------
// embed v2（editor-core 内核面，P4-5 骨架 + P5-9 R-4 落地；契约见
// docs/design/editor-core-rfc.md 9.6「embed-sdk v2」节）。CP 口径 = story + character position。
// 启用：init 参数 `editorCore: true` + `apiVersion: 2`（或 features 数组）——
// editor 侧名单与本名单 parity 挂载（server.ts），v2 方法全部走内核 api。
// R-4 面（setUser / revisions.* / getDocx({ revisions }) 三态 /
// revisionStatusChange v2 载荷）自 P5-9 波起为真实实现（内核 EditorAPI 对应面）。
// ---------------------------------------------------------------------------
/** v2 方法面名单（与 editor server 挂载面的同一事实源）。 */
export const DOCK_EMBED_V2_METHODS = [
    'getApiInfo',
    'insertText',
    'replaceRange',
    'applyCharFormat',
    'applyParaFormat',
    'execCommand',
    'getSelection',
    'setSelection',
    'getText',
    'undo',
    'redo',
    'transact',
    // —— R-4（修订/作者面，P5-9 落地）——
    'setUser',
    'revisionsSetTracking',
    'revisionsIsTracking',
    'revisionsList',
    'revisionsAccept',
    'revisionsReject',
    'revisionsAcceptAll',
    'revisionsRejectAll',
];
/** v2 事件面名单。`selectionchange`/`revisionStatusChange` 与 v1 同名：v2 协商会话内
 *  载荷升级（selectionchange → CP 选区 + 派生上下文；revisionStatusChange → 内核派生态
 *  {tracking, author?, pending}，R-4），按协商版本分流（「v1 宿主忽略新事件即可」）。 */
export const DOCK_EMBED_V2_EVENTS = [
    'change',
    'selectionchange',
    'historychange',
    'revisionStatusChange',
];
// 部署基座（2026-08-26 起 = kstatic 下发的 /pages/dock/，原 /dock/ 随 nginx 镜像部署退役）
const DEFAULT_APP_PATH = '/pages/dock/';
const DEFAULT_LOAD_TIMEOUT = 30000;
// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------
const isDestroyedConnectionError = (error) => {
    return error instanceof PenpalError && error.code === ErrorCode.ConnectionDestroyed;
};
const normalizeError = (error) => {
    if (error instanceof Error)
        return error;
    if (error && typeof error === 'object' && 'message' in error) {
        const data = error;
        const normalizedError = new Error(String(data.message ?? 'Dock embed error'));
        if (typeof data.name === 'string')
            normalizedError.name = data.name;
        if (typeof data.stack === 'string')
            normalizedError.stack = data.stack;
        return normalizedError;
    }
    return new Error(String(error));
};
const getDefaultHost = () => {
    if (typeof window === 'undefined') {
        return 'http://localhost';
    }
    return window.location.origin;
};
/** 拼出 embed 页完整地址 + URL query（仅显式传入的 option 落 query）。 */
export const buildDockEmbedURL = (options = {}) => {
    const input = options.url || `${getDefaultHost()}${DEFAULT_APP_PATH}embed`;
    // 基座形态（以 / 结尾）自动补页面名；完整页地址直用；相对路径按当前 origin 解析
    const url = new URL(input.endsWith('/') ? `${input}embed` : input, getDefaultHost());
    if (options.editable !== undefined) {
        url.searchParams.set('editable', String(options.editable));
    }
    if (options.renderEngine !== undefined) {
        url.searchParams.set('renderEngine', options.renderEngine);
    }
    if (options.reviewView !== undefined) {
        url.searchParams.set('reviewView', options.reviewView);
    }
    if (options.revisionReview !== undefined) {
        url.searchParams.set('revisionReview', String(options.revisionReview));
    }
    if (options.theme !== undefined) {
        url.searchParams.set('theme', options.theme);
    }
    if (options.locale !== undefined) {
        url.searchParams.set('locale', options.locale);
    }
    if (options.commentRail !== undefined) {
        url.searchParams.set('commentRail', String(options.commentRail));
    }
    if (options.sidebar !== undefined) {
        url.searchParams.set('sidebar', String(options.sidebar));
    }
    if (options.toolbar !== undefined) {
        url.searchParams.set('toolbar', String(options.toolbar));
    }
    if (options.editorCore !== undefined) {
        url.searchParams.set('editorCore', String(options.editorCore));
    }
    if (options.quoteAnnotation !== undefined) {
        url.searchParams.set('quoteAnnotation', String(options.quoteAnnotation));
    }
    if (options.apiVersion !== undefined) {
        url.searchParams.set('apiVersion', String(options.apiVersion));
    }
    if (options.features !== undefined) {
        url.searchParams.set('features', options.features.join(','));
    }
    return url.toString();
};
const createIframe = (target) => {
    const iframe = target instanceof HTMLIFrameElement ? target : document.createElement('iframe');
    iframe.allow = 'fullscreen; clipboard-read; clipboard-write';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.frameBorder = '0';
    iframe.style.display = 'block';
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    if (!(target instanceof HTMLIFrameElement)) {
        target.replaceChildren(iframe);
    }
    return iframe;
};
const loadIframe = (iframe, src, timeout) => {
    return new Promise((resolve, reject) => {
        let settled = false;
        let timer;
        const cleanup = () => {
            iframe.removeEventListener('load', handleLoad);
            clearTimeout(timer);
        };
        const settle = (callback) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            callback();
        };
        const handleLoad = () => {
            settle(resolve);
        };
        timer = setTimeout(() => {
            settle(() => reject(new Error('Dock embed iframe load timeout')));
        }, timeout);
        iframe.addEventListener('load', handleLoad);
        iframe.src = src;
    });
};
const normalizeLoadEventMeta = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    const pages = Number(data.pages);
    if (!Number.isFinite(pages))
        return undefined;
    return {
        ...(typeof data.fileName === 'string' ? { fileName: data.fileName } : {}),
        pages,
    };
};
/** annotation 嵌套结构校验（X7：畸形 payload 不穿透到宿主 handler）。 */
const isValidAnnotation = (v) => {
    if (!v || typeof v !== 'object')
        return false;
    const a = v;
    if (typeof a.id !== 'string' || typeof a.content !== 'string' || typeof a.createdAt !== 'string')
        return false;
    const anchor = a.anchor;
    if (!anchor || typeof anchor !== 'object')
        return false;
    const an = anchor;
    return typeof an.blockIndex === 'number' && typeof an.startOffset === 'number'
        && typeof an.endOffset === 'number' && typeof an.quote === 'string';
};
const normalizeAnnotationChangeEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (data.op !== 'upsert' && data.op !== 'remove' && data.op !== 'clear')
        return undefined;
    return {
        op: data.op,
        ...(data.annotation && isValidAnnotation(data.annotation)
            ? { annotation: data.annotation }
            : {}),
    };
};
const normalizeReviewViewChangeEvent = (payload) => {
    // 容忍 server 直传 mode 字符串
    const mode = payload && typeof payload === 'object' ? payload.mode : payload;
    if (mode === 'final' || mode === 'markup' || mode === 'original')
        return { mode };
    return undefined;
};
const normalizeScaleChangeEvent = (payload) => {
    // 容忍 server 直传 scale 数字
    const value = payload && typeof payload === 'object' ? payload.scale : payload;
    const scale = Number(value);
    if (!Number.isFinite(scale))
        return undefined;
    return { scale };
};
/** revision 嵌套结构校验（X7：畸形 payload 不穿透到宿主 handler）。 */
const isValidRevisionItem = (v) => {
    if (!v || typeof v !== 'object')
        return false;
    const r = v;
    return typeof r.id === 'string' && typeof r.kind === 'string'
        && typeof r.text === 'string' && typeof r.status === 'string'
        && Array.isArray(r.anchorIds);
};
const normalizeRevisionStatusChangeEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (typeof data.id !== 'string')
        return undefined;
    if (data.status !== 'pending' && data.status !== 'accepted' && data.status !== 'rejected')
        return undefined;
    return {
        id: data.id,
        status: data.status,
        ...(data.revision && isValidRevisionItem(data.revision) ? { revision: data.revision } : {}),
        ...(data.source === 'ui' || data.source === 'api' ? { source: data.source } : {}),
        ...(typeof data.count === 'number' ? { count: data.count } : {}),
    };
};
const normalizeRevisionReviewActionEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (data.action !== 'write' && data.action !== 'cancel')
        return undefined;
    return {
        action: data.action,
        ...(typeof data.applied === 'number' ? { applied: data.applied } : {}),
        ...(typeof data.skipped === 'number' ? { skipped: data.skipped } : {}),
        ...(typeof data.remaining === 'number' ? { remaining: data.remaining } : {}),
    };
};
const normalizeRailVisibilityChangeEvent = (payload) => {
    // 容忍 server 直传 visible 布尔
    const value = payload && typeof payload === 'object' ? payload.visible : payload;
    if (typeof value !== 'boolean')
        return undefined;
    return { visible: value };
};
const SELECTION_RECT_KEYS = ['x', 'y', 'width', 'height', 'top', 'right', 'bottom', 'left'];
const normalizeSelectionChangeEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (!data.rect || typeof data.rect !== 'object')
        return undefined;
    if (typeof data.text !== 'string' || typeof data.collapsed !== 'boolean')
        return undefined;
    const raw = data.rect;
    const values = SELECTION_RECT_KEYS.map(key => Number(raw[key]));
    if (values.some(value => !Number.isFinite(value)))
        return undefined;
    const [x, y, width, height, top, right, bottom, left] = values;
    return {
        rect: { x, y, width, height, top, right, bottom, left },
        text: data.text,
        collapsed: data.collapsed,
    };
};
/** 引用批注条目校验（X7 同纪律：畸形 payload 不穿透到宿主 handler）。 */
const isValidQuoteAnnotation = (v) => {
    if (!v || typeof v !== 'object')
        return false;
    const e = v;
    if (typeof e.id !== 'string' || typeof e.quote !== 'string')
        return false;
    if (e.annotation !== undefined && typeof e.annotation !== 'string')
        return false;
    if (e.index !== undefined && e.index !== null && typeof e.index !== 'number' && typeof e.index !== 'string')
        return false;
    if (e.createdAt !== undefined && typeof e.createdAt !== 'string')
        return false;
    const anchor = e.anchor;
    if (!anchor || typeof anchor !== 'object')
        return false;
    const an = anchor;
    return (typeof an.blockIndex === 'number' &&
        typeof an.startOffset === 'number' &&
        typeof an.endOffset === 'number' &&
        (an.endBlockIndex === undefined || typeof an.endBlockIndex === 'number') &&
        (an.cellPath === undefined ||
            (Array.isArray(an.cellPath) && an.cellPath.length === 3 && an.cellPath.every(n => typeof n === 'number'))) &&
        (an.endCellPath === undefined ||
            (Array.isArray(an.endCellPath) && an.endCellPath.length === 3 && an.endCellPath.every(n => typeof n === 'number'))) &&
        (an.story === undefined || typeof an.story === 'string'));
};
const normalizeQuoteAnnotationChangeEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (!Array.isArray(data.entries) || !data.change || typeof data.change !== 'object')
        return undefined;
    const change = data.change;
    if (change.type !== 'quote' && change.type !== 'annotate' && change.type !== 'update' && change.type !== 'remove' && change.type !== 'clear' && change.type !== 'reanchor')
        return undefined;
    if (change.id !== undefined && typeof change.id !== 'string')
        return undefined;
    for (const e of data.entries)
        if (!isValidQuoteAnnotation(e))
            return undefined;
    return {
        entries: data.entries,
        change: { type: change.type, ...(change.id !== undefined ? { id: change.id } : {}) },
    };
};
// ---- v2 事件归一化（P4-5）：轻校验——内核对端是信任源，畸形 payload 不穿透 ----
const isValidV2Selection = (v) => {
    if (!v || typeof v !== 'object')
        return false;
    const s = v;
    if (s.kind === 'none')
        return true;
    if (typeof s.story !== 'string')
        return false;
    if (s.kind === 'object')
        return typeof s.cp === 'number';
    if (s.kind === 'text')
        return typeof s.anchor === 'number' && typeof s.head === 'number';
    return false;
};
const normalizeV2SelectionChangeEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (!isValidV2Selection(data.selection))
        return undefined;
    if (!data.context || typeof data.context !== 'object')
        return undefined;
    const cause = data.cause;
    if (cause !== 'user' && cause !== 'change' && cause !== 'api' && cause !== 'history')
        return undefined;
    return { selection: data.selection, context: data.context, cause };
};
const normalizeV2ChangeEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (typeof data.version !== 'number' || typeof data.origin !== 'string' || !Array.isArray(data.stories))
        return undefined;
    const stories = [];
    for (const s of data.stories) {
        const it = s;
        if (!it || typeof it.story !== 'string' || typeof it.from !== 'number' || typeof it.to !== 'number')
            return undefined;
        stories.push({ story: it.story, from: it.from, to: it.to });
    }
    return {
        version: data.version,
        origin: data.origin,
        stories,
        ...(data.context && typeof data.context === 'object' ? { context: data.context } : {}),
    };
};
const normalizeV2HistoryChangeEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (typeof data.canUndo !== 'boolean' || typeof data.canRedo !== 'boolean')
        return undefined;
    return { canUndo: data.canUndo, canRedo: data.canRedo };
};
const normalizeV2RevisionStatusEvent = (payload) => {
    if (!payload || typeof payload !== 'object')
        return undefined;
    const data = payload;
    if (typeof data.tracking !== 'boolean' || typeof data.pending !== 'number')
        return undefined;
    return {
        tracking: data.tracking,
        ...(typeof data.author === 'string' ? { author: data.author } : {}),
        pending: data.pending,
    };
};
const validateDocumentInput = (input) => {
    const data = input;
    const hasDocxSrc = data.docxSrc !== undefined && data.docxSrc !== null;
    const hasDockFiles = data.dockFiles !== undefined && data.dockFiles !== null;
    if (hasDocxSrc && hasDockFiles) {
        throw new Error('Dock embed setDocument: docxSrc and dockFiles are mutually exclusive');
    }
    if (!hasDocxSrc && !hasDockFiles) {
        throw new Error('Dock embed setDocument: either docxSrc or dockFiles is required');
    }
};
// ---------------------------------------------------------------------------
// createDockEmbed
// ---------------------------------------------------------------------------
export async function createDockEmbed(target, options = {}) {
    const embedURL = buildDockEmbedURL(options);
    const iframe = createIframe(target);
    const shouldRemoveIframe = !(target instanceof HTMLIFrameElement);
    const loadTimeout = options.loadTimeout ?? DEFAULT_LOAD_TIMEOUT;
    const eventHandlers = {};
    let connection;
    let remote;
    let destroyed = false;
    const ensureActive = () => {
        if (destroyed || !remote) {
            throw new Error('Dock embed instance has been destroyed');
        }
        return remote;
    };
    const on = (event, handler) => {
        const handlers = eventHandlers[event] ?? new Set();
        eventHandlers[event] = handlers;
        handlers.add(handler);
    };
    const off = (event, handler) => {
        eventHandlers[event]?.delete(handler);
    };
    const emitEvent = (event, payload) => {
        eventHandlers[event]?.forEach(handler => {
            try {
                handler(payload);
            }
            catch (error) {
                setTimeout(() => {
                    throw error;
                });
            }
        });
    };
    const emitError = (error) => {
        emitEvent('error', normalizeError(error));
    };
    const emitInternalEvent = (event, payload) => {
        if (destroyed)
            return;
        if (event === 'ready') {
            emitEvent('ready', undefined);
        }
        else if (event === 'load') {
            const meta = normalizeLoadEventMeta(payload);
            if (meta)
                emitEvent('load', meta);
        }
        else if (event === 'error') {
            emitError(payload);
        }
        else if (event === 'annotationChange') {
            const change = normalizeAnnotationChangeEvent(payload);
            if (change)
                emitEvent('annotationChange', change);
        }
        else if (event === 'reviewViewChange') {
            const change = normalizeReviewViewChangeEvent(payload);
            if (change)
                emitEvent('reviewViewChange', change);
        }
        else if (event === 'revisionStatusChange') {
            // 协商版本分流（selectionchange 同例）：tracking 布尔在场 = v2 内核派生态口径（R-4）
            const raw = payload;
            if (raw && typeof raw === 'object' && typeof raw.tracking === 'boolean') {
                const v2 = normalizeV2RevisionStatusEvent(payload);
                if (v2)
                    emitEvent('revisionStatusChange', v2);
            }
            else {
                const change = normalizeRevisionStatusChangeEvent(payload);
                if (change)
                    emitEvent('revisionStatusChange', change);
            }
        }
        else if (event === 'scaleChange') {
            const change = normalizeScaleChangeEvent(payload);
            if (change)
                emitEvent('scaleChange', change);
        }
        else if (event === 'revisionReviewAction') {
            const action = normalizeRevisionReviewActionEvent(payload);
            if (action)
                emitEvent('revisionReviewAction', action);
        }
        else if (event === 'railVisibilityChange') {
            const change = normalizeRailVisibilityChangeEvent(payload);
            if (change)
                emitEvent('railVisibilityChange', change);
        }
        else if (event === 'selectionchange') {
            // 协商版本分流：rect 在场 = v1 口径；selection 在场 = v2 CP 口径（P4-5）
            const raw = payload;
            if (raw && typeof raw === 'object' && raw.selection !== undefined) {
                const v2 = normalizeV2SelectionChangeEvent(payload);
                if (v2)
                    emitEvent('selectionchange', v2);
            }
            else {
                const change = normalizeSelectionChangeEvent(payload);
                if (change)
                    emitEvent('selectionchange', change);
            }
        }
        else if (event === 'change') {
            const change = normalizeV2ChangeEvent(payload);
            if (change)
                emitEvent('change', change);
        }
        else if (event === 'historychange') {
            const change = normalizeV2HistoryChangeEvent(payload);
            if (change)
                emitEvent('historychange', change);
        }
        else if (event === 'quoteAnnotationChange') {
            const change = normalizeQuoteAnnotationChangeEvent(payload);
            if (change)
                emitEvent('quoteAnnotationChange', change);
        }
    };
    const destroy = () => {
        if (destroyed)
            return;
        destroyed = true;
        // X6 波：server 侧的 destroy RPC（server.ts 注册时挂的 cleanup——退订事件 +
        //  清 remote 引用）也要走到——此前只调 connection.destroy() 会把它留成死代码，
        //  server 的事件订阅与 remote 引用残留、后续控制器事件在已销毁 proxy 上同步
        //  throw CONNECTION_DESTROYED（review.md X6；penpal 对端 DESTROY 只销毁连接本身）
        try {
            void remote?.destroy?.().catch(() => { });
        }
        catch {
            // 连接已坏时静默（本地 cleanup 照常走）
        }
        connection?.destroy();
        connection = undefined;
        remote = undefined;
        if (shouldRemoveIframe) {
            iframe.remove();
        }
        Object.values(eventHandlers).forEach(handlers => handlers?.clear());
    };
    // 建连失败时的现场清理（实例尚未交出，只回滚 DOM / Penpal）
    const cleanupPartial = () => {
        connection?.destroy();
        connection = undefined;
        if (shouldRemoveIframe) {
            iframe.remove();
        }
    };
    const hostMethods = {
        emitSDKEvent(event, payload) {
            emitInternalEvent(event, payload);
        },
    };
    try {
        await loadIframe(iframe, embedURL, loadTimeout);
    }
    catch (error) {
        // 实例还没返回，error 事件通常尚无监听者；仍以 reject 为主通道
        emitError(error);
        cleanupPartial();
        throw error;
    }
    if (!iframe.contentWindow) {
        const error = new Error('Dock embed iframe window is unavailable');
        emitError(error);
        cleanupPartial();
        throw error;
    }
    const messenger = new WindowMessenger({
        remoteWindow: iframe.contentWindow,
        allowedOrigins: [options.targetOrigin || new URL(embedURL).origin],
    });
    connection = connect({
        messenger,
        methods: hostMethods,
    });
    try {
        remote = await connection.promise;
    }
    catch (error) {
        const connectError = isDestroyedConnectionError(error)
            ? new Error('Dock embed connection was destroyed', { cause: error })
            : normalizeError(error);
        emitError(connectError);
        cleanupPartial();
        throw connectError;
    }
    const callRemote = async (callback) => {
        try {
            return await callback(ensureActive());
        }
        catch (error) {
            if (isDestroyedConnectionError(error)) {
                const destroyedError = new Error('Dock embed connection has been destroyed', { cause: error });
                emitError(destroyedError);
                throw destroyedError;
            }
            emitError(error);
            throw error;
        }
    };
    return {
        iframe,
        remote,
        on,
        off,
        async setDocument(input) {
            // docxSrc / dockFiles 同传 = 客户端误用，直接 reject（不派发 error 事件）
            validateDocumentInput(input);
            await callRemote(remoteMethods => remoteMethods.setDocument(input));
        },
        getDocxAudit() {
            return callRemote(remoteMethods => remoteMethods.getDocxAudit());
        },
        getDocx(opts) {
            return callRemote(remoteMethods => remoteMethods.getDocx(opts));
        },
        getDockFiles() {
            return callRemote(remoteMethods => remoteMethods.getDockFiles());
        },
        setEditable(editable) {
            return callRemote(remoteMethods => remoteMethods.setEditable(editable));
        },
        setRenderEngine(engine) {
            return callRemote(remoteMethods => remoteMethods.setRenderEngine(engine));
        },
        setCommentRailVisible(show) {
            return callRemote(remoteMethods => remoteMethods.setCommentRailVisible(show));
        },
        setSidebarVisible(show) {
            return callRemote(remoteMethods => remoteMethods.setSidebarVisible(show));
        },
        setToolbarVisible(show) {
            return callRemote(remoteMethods => remoteMethods.setToolbarVisible(show));
        },
        setReviewView(mode) {
            return callRemote(remoteMethods => remoteMethods.setReviewView(mode));
        },
        setRevisionReview(enabled) {
            return callRemote(remoteMethods => remoteMethods.setRevisionReview(enabled));
        },
        getRevisions() {
            return callRemote(remoteMethods => remoteMethods.getRevisions());
        },
        setRevisionStatus(id, status) {
            return callRemote(remoteMethods => remoteMethods.setRevisionStatus(id, status));
        },
        setAllRevisionStatus(status) {
            return callRemote(remoteMethods => remoteMethods.setAllRevisionStatus(status));
        },
        commitRevisions() {
            return callRemote(remoteMethods => remoteMethods.commitRevisions());
        },
        clearRevisionStatuses() {
            return callRemote(remoteMethods => remoteMethods.clearRevisionStatuses());
        },
        setTheme(mode) {
            return callRemote(remoteMethods => remoteMethods.setTheme(mode));
        },
        setLocale(locale) {
            return callRemote(remoteMethods => remoteMethods.setLocale(locale));
        },
        fitToScreen() {
            return callRemote(remoteMethods => remoteMethods.fitToScreen());
        },
        setScale(scale) {
            return callRemote(remoteMethods => remoteMethods.setScale(scale));
        },
        getCurrentScale() {
            return callRemote(remoteMethods => remoteMethods.getCurrentScale());
        },
        enterAnnotationMode() {
            return callRemote(remoteMethods => remoteMethods.enterAnnotationMode());
        },
        exitAnnotationMode() {
            return callRemote(remoteMethods => remoteMethods.exitAnnotationMode());
        },
        getAnnotations() {
            return callRemote(remoteMethods => remoteMethods.getAnnotations());
        },
        upsertAnnotation(annotation) {
            return callRemote(remoteMethods => remoteMethods.upsertAnnotation(annotation));
        },
        removeAnnotation(id) {
            return callRemote(remoteMethods => remoteMethods.removeAnnotation(id));
        },
        clearAnnotations() {
            return callRemote(remoteMethods => remoteMethods.clearAnnotations());
        },
        // ---- v2 面（P4-5 骨架） ----
        getApiInfo() {
            return callRemote(remoteMethods => remoteMethods.getApiInfo());
        },
        insertText(text, at) {
            return callRemote(remoteMethods => remoteMethods.insertText(text, at)).then(() => undefined);
        },
        replaceRange(range, text) {
            return callRemote(remoteMethods => remoteMethods.replaceRange(range, text)).then(() => undefined);
        },
        applyCharFormat(range, patch) {
            return callRemote(remoteMethods => remoteMethods.applyCharFormat(range, patch)).then(() => undefined);
        },
        applyParaFormat(range, patch) {
            return callRemote(remoteMethods => remoteMethods.applyParaFormat(range, patch)).then(() => undefined);
        },
        execCommand(id, args) {
            return callRemote(remoteMethods => remoteMethods.execCommand(id, args));
        },
        getSelection() {
            return callRemote(remoteMethods => remoteMethods.getSelection());
        },
        setSelection(selection) {
            return callRemote(remoteMethods => remoteMethods.setSelection(selection)).then(() => undefined);
        },
        getText(range) {
            return callRemote(remoteMethods => remoteMethods.getText(range));
        },
        undo() {
            return callRemote(remoteMethods => remoteMethods.undo()).then(() => undefined);
        },
        redo() {
            return callRemote(remoteMethods => remoteMethods.redo()).then(() => undefined);
        },
        transact(ops) {
            return callRemote(remoteMethods => remoteMethods.transact(ops)).then(() => undefined);
        },
        // R-4 面（P5-9 落地）
        setUser(user) {
            return callRemote(remoteMethods => remoteMethods.setUser(user)).then(() => undefined);
        },
        revisionsSetTracking(on) {
            return callRemote(remoteMethods => remoteMethods.revisionsSetTracking(on));
        },
        revisionsIsTracking() {
            return callRemote(remoteMethods => remoteMethods.revisionsIsTracking());
        },
        revisionsList() {
            return callRemote(remoteMethods => remoteMethods.revisionsList());
        },
        revisionsAccept(id) {
            return callRemote(remoteMethods => remoteMethods.revisionsAccept(id));
        },
        revisionsReject(id) {
            return callRemote(remoteMethods => remoteMethods.revisionsReject(id));
        },
        revisionsAcceptAll() {
            return callRemote(remoteMethods => remoteMethods.revisionsAcceptAll());
        },
        revisionsRejectAll() {
            return callRemote(remoteMethods => remoteMethods.revisionsRejectAll());
        },
        // ---- gotoHighlight（ref 卡片场景，goto 波） ----
        gotoHighlight(query) {
            return callRemote(remoteMethods => remoteMethods.gotoHighlight(query));
        },
        clearHighlight() {
            return callRemote(remoteMethods => remoteMethods.clearHighlight());
        },
        // ---- 引用批注（会话态，0.3.0 未发布） ----
        setQuoteAnnotations(entries) {
            return callRemote(remoteMethods => remoteMethods.setQuoteAnnotations(entries));
        },
        getQuoteAnnotations() {
            return callRemote(remoteMethods => remoteMethods.getQuoteAnnotations());
        },
        removeQuoteAnnotation(id) {
            return callRemote(remoteMethods => remoteMethods.removeQuoteAnnotation(id));
        },
        clearQuoteAnnotations() {
            return callRemote(remoteMethods => remoteMethods.clearQuoteAnnotations());
        },
        locateQuoteAnnotation(id, opts) {
            return callRemote(remoteMethods => remoteMethods.locateQuoteAnnotation(id, opts));
        },
        destroy,
    };
}
