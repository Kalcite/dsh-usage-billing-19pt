/**
 * DeepSeek 官方账户余额。
 *
 * 数据来源是官方接口（**只读**）：
 *
 *   GET https://api.deepseek.com/user/balance
 *   Authorization: Bearer <API_KEY>
 *
 * 返回：
 *
 * ```json
 * { "is_available": true,
 *   "balance_infos": [ { "currency": "CNY", "total_balance": "110.00",
 *                        "granted_balance": "10.00", "topped_up_balance": "100.00" } ] }
 * ```
 *
 * 官方文档：https://api-docs.deepseek.com/api/get-user-balance
 *
 * ## API Key 从哪来
 *
 * 按优先级依次尝试（**都不会被记录到日志、也不会通过路由暴露出去**）：
 *
 *   1. 插件配置 `apiKey`（设置 → 插件 → dsh-usage-billing-19pt，由 Loader 持久化）；
 *   2. 环境变量 `DEEPSEEK_API_KEY`；
 *   3. `$DSH_HOME/.credentials.yaml` 里 `refs.DEEPSEEK_API_KEY` 的值。
 *
 * 第 3 条是 DSH 自己的凭据存储。实测其形状是：
 *
 * ```yaml
 * refs:
 *   DEEPSEEK_API_KEY: sk-…        # 这里直接就是 key 本身，不是引用 id
 * records:
 *   …                             # 别的凭据（secret / token），与本插件无关
 * ```
 *
 * 因此只需按名字取那一行的值，**不要**去 `records` 里找——那里放的是另一份 secret。
 *
 * ## 为什么不放在 /summary 里
 *
 * 余额要打一次外网请求。放进 `/summary` 会让「本地扫描看板」被网络延迟或 DeepSeek
 * 接口抖动拖慢；独立成 `/balance` 后，余额失败只影响它自己那一块，看板照常。
 *
 * @module dsh-usage-billing-19pt/balance
 */
/** 官方余额接口。 */
export declare const BALANCE_ENDPOINT = "https://api.deepseek.com/user/balance";
/** 单次请求超时（毫秒）。 */
export declare const BALANCE_TIMEOUT_MS = 8000;
/** 成功结果的缓存时长（毫秒）。 */
export declare const BALANCE_CACHE_MS: number;
/** 失败结果的缓存时长（毫秒）：短一些，接口恢复后能尽快自愈。 */
export declare const BALANCE_ERROR_CACHE_MS: number;
/** 凭据文件名（位于 `$DSH_HOME` 下）。 */
export declare const CREDENTIALS_FILENAME = ".credentials.yaml";
/** API Key 的来源，仅用于界面提示，**不含 Key 本身**。 */
export type ApiKeySource = 'config' | 'env' | 'credentials-file';
/** 一种货币的余额。 */
export interface BalanceInfo {
    /** `CNY` / `USD` */
    currency: string;
    /** 总可用余额（含赠金与充值） */
    totalBalance: number;
    /** 未过期的赠金 */
    grantedBalance: number;
    /** 充值余额 */
    toppedUpBalance: number;
}
/** 一次余额查询的结果。 */
export interface BalanceSnapshot {
    /** 是否找到了 API Key */
    configured: boolean;
    /** Key 的来源（不暴露 Key） */
    source: ApiKeySource | null;
    /** 账户余额是否足以继续调用；拿不到时为 null */
    isAvailable: boolean | null;
    /** 各币种余额 */
    infos: BalanceInfo[];
    /** 拉取时间（epoch 毫秒）；从未成功拉取时为 0 */
    fetchedAt: number;
    /** 失败原因；成功或未配置时为 null */
    error: string | null;
}
/** 一次解析出来的 Key。 */
export interface ResolvedApiKey {
    key: string | null;
    source: ApiKeySource | null;
}
/**
 * 一个看起来合法的 Key：可打印 ASCII、不含空白、长度不小于 16。
 *
 * 刻意不强制 `sk-` 前缀——配置字段里用户可能粘贴别的前缀；过严的校验只会把
 * 可用配置判成无效。
 * @param value - 候选值。
 * @returns 像 Key 则为 true。
 */
export declare function looksLikeApiKey(value: string): boolean;
/**
 * 从 DSH 的 `.credentials.yaml` 文本里取 `DEEPSEEK_API_KEY`。
 *
 * 只认 `DEEPSEEK_API_KEY` 这一行，**不**去 `records` 里翻 `payload.secret`
 * （那是另一份凭据）。任何异常形态都返回 `null`，由调用方退回「未配置」。
 *
 * @param text - 凭据文件内容。
 * @returns Key 或 `null`。
 */
export declare function parseCredentialsApiKey(text: string): string | null;
/** 解析 Key 的输入。 */
export interface ResolveApiKeyOptions {
    /** 插件配置里的 `apiKey`（可为空） */
    configured?: string;
    /** 环境变量表；默认 `process.env` */
    env?: Record<string, string | undefined>;
    /** 凭据文件路径；不存在时忽略 */
    credentialsPath?: string;
    /** 读文件函数（测试注入） */
    readFile?: (file: string) => string;
}
/**
 * 按优先级解析 API Key：配置 → 环境变量 → 凭据文件。
 * @param options - 见 {@link ResolveApiKeyOptions}。
 * @returns Key 与来源；都没有时为 `{ key: null, source: null }`。
 */
export declare function resolveApiKey(options?: ResolveApiKeyOptions): ResolvedApiKey;
/**
 * 把官方响应解析成结构化余额。
 * @param payload - `JSON.parse` 之后的对象。
 * @returns `{ isAvailable, infos }`；形状不对时返回 `null`。
 */
export declare function parseBalanceResponse(payload: unknown): {
    isAvailable: boolean | null;
    infos: BalanceInfo[];
} | null;
/** 余额读取器的选项。 */
export interface BalanceReaderOptions extends ResolveApiKeyOptions {
    /** 注入的 fetch（测试用）；默认全局 `fetch` */
    fetchImpl?: typeof fetch;
    /** 当前时间（测试用）；默认 `Date.now` */
    now?: () => number;
    /** 成功缓存时长 */
    cacheMs?: number;
    /** 失败缓存时长 */
    errorCacheMs?: number;
    /** 超时毫秒 */
    timeoutMs?: number;
    /** 接口地址（测试用） */
    endpoint?: string;
}
/** 余额读取器。 */
export interface BalanceReader {
    /** 读取余额；`force` 为 true 时跳过缓存 */
    read(force?: boolean): Promise<BalanceSnapshot>;
    /** 查看当前缓存（不触发请求） */
    peek(): BalanceSnapshot | null;
}
/** 未配置时的空快照。 */
export declare function emptySnapshot(source?: ApiKeySource | null, error?: string | null): BalanceSnapshot;
/**
 * 造一个带 TTL 缓存的余额读取器。
 *
 * 缓存成功结果 `cacheMs`、失败结果 `errorCacheMs`：余额变化很慢，但接口抖动时
 * 不该让界面一直卡在错误上。
 *
 * @param options - 见 {@link BalanceReaderOptions}。
 * @returns 读取器。
 */
export declare function createBalanceReader(options?: BalanceReaderOptions): BalanceReader;
/**
 * 近 7 天日均花费与「余额还能用几天」的粗略预估。
 *
 * 只按**最近 7 天**的日均消耗线性外推，不预测未来用量变化；没有用量时返回
 * `days === null`（而不是 Infinity）。
 *
 * @param dailyCosts - 最近若干天的费用（元），顺序无关。
 * @param totalBalance - 当前总余额（与 `dailyCosts` 同币种时才有意义）。
 * @param windowDays - 计算日期的窗口天数（默认 7）。
 * @returns `{ avgDaily, days, depletionDate }`，`depletionDate` 为 `YYYY-MM-DD` 或 null。
 */
export declare function estimateRunway(dailyCosts: readonly number[], totalBalance: number, windowDays?: number): {
    avgDaily: number;
    days: number | null;
    depletionDate: string | null;
};
