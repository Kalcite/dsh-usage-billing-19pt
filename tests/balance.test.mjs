// DeepSeek 官方余额：Key 解析、响应解析、带缓存的读取器、续航预估。
// 全部用假 fetch，**绝不联网**。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  BALANCE_ENDPOINT,
  createBalanceReader,
  estimateRunway,
  looksLikeApiKey,
  parseBalanceResponse,
  parseCredentialsApiKey,
  resolveApiKey,
} from '../lib/balance.js'

/** 一个形状真实的 Key（35 字符，`sk-` + 32）。 */
const KEY = 'sk-' + 'a'.repeat(32)

/** 另一个 Key，用于区分优先级。 */
const KEY_ENV = 'sk-' + 'b'.repeat(32)

/** 配置里填的 Key。 */
const KEY_CFG = 'sk-' + 'c'.repeat(32)

/**
 * 一份形状与真实 `.credentials.yaml` 一致的凭据文本。
 *
 * 关键点：`refs.DEEPSEEK_API_KEY` 直接就是 Key；`records` 里还有**另一份** secret，
 * 绝不能被当成 API Key 取出来。
 */
const CREDENTIALS = [
  'version: 1',
  'refs:',
  `  DEEPSEEK_API_KEY: ${KEY}`,
  'records:',
  '  3f2a9c:',
  '    kind: opaque',
  '    payload:',
  '      version: 1',
  '      secret: sk-do-not-use-this-one-0000000000',
  '',
].join('\n')

/** 官方接口的正常响应。 */
const GOOD_RESPONSE = {
  is_available: true,
  balance_infos: [
    { currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' },
  ],
}

/* ------------------------------------------------------------ Key 解析 */

test('从凭据文件里取 refs.DEEPSEEK_API_KEY，而不是 records 里的 secret', () => {
  assert.equal(parseCredentialsApiKey(CREDENTIALS), KEY)
  assert.ok(!parseCredentialsApiKey(CREDENTIALS).includes('do-not-use'))
})

test('凭据文件的值支持引号与行尾注释', () => {
  const quoted = ['refs:', `  DEEPSEEK_API_KEY: "${KEY}"`].join('\n')
  assert.equal(parseCredentialsApiKey(quoted), KEY)
  const single = ['refs:', `  DEEPSEEK_API_KEY: '${KEY}'`].join('\n')
  assert.equal(parseCredentialsApiKey(single), KEY)
  const commented = ['refs:', `  DEEPSEEK_API_KEY: ${KEY} # main key`].join('\n')
  assert.equal(parseCredentialsApiKey(commented), KEY)
})

test('凭据文件异常形态一律返回 null，不猜', () => {
  assert.equal(parseCredentialsApiKey(''), null)
  assert.equal(parseCredentialsApiKey('refs:\n  OTHER_KEY: abc'), null)
  assert.equal(parseCredentialsApiKey('refs:\n  DEEPSEEK_API_KEY: short'), null, '太短不算 Key')
  assert.equal(parseCredentialsApiKey('refs:\n  DEEPSEEK_API_KEY: "has space here"'), null)
  assert.equal(parseCredentialsApiKey('records:\n  a:\n    payload:\n      secret: sk-aaaaaaaaaaaaaaaaaaaa'), null,
    '没有 refs 行时不应去 records 里捡 secret')
})

test('looksLikeApiKey 只要求可打印 ASCII、无空白、长度足够', () => {
  assert.equal(looksLikeApiKey(KEY), true)
  assert.equal(looksLikeApiKey('short'), false)
  assert.equal(looksLikeApiKey('has space in it at all'), false)
  assert.equal(looksLikeApiKey('sk-' + 'a'.repeat(40)), true, '不强制 sk- 前缀')
})

test('Key 优先级：配置 > 环境变量 > 凭据文件', () => {
  const readFile = (file) => {
    if (file === '/creds.yaml') return CREDENTIALS
    throw new Error('ENOENT')
  }

  assert.deepEqual(
    resolveApiKey({ configured: KEY_CFG, env: { DEEPSEEK_API_KEY: KEY_ENV }, credentialsPath: '/creds.yaml', readFile }),
    { key: KEY_CFG, source: 'config' },
  )
  assert.deepEqual(
    resolveApiKey({ env: { DEEPSEEK_API_KEY: KEY_ENV }, credentialsPath: '/creds.yaml', readFile }),
    { key: KEY_ENV, source: 'env' },
  )
  assert.deepEqual(
    resolveApiKey({ env: {}, credentialsPath: '/creds.yaml', readFile }),
    { key: KEY, source: 'credentials-file' },
  )
  assert.deepEqual(
    resolveApiKey({ env: {}, credentialsPath: '/missing.yaml', readFile }),
    { key: null, source: null },
  )
})

test('配置里是空白或明显无效时不挡住后续来源', () => {
  const readFile = () => CREDENTIALS
  assert.equal(
    resolveApiKey({ configured: '   ', env: {}, credentialsPath: '/creds.yaml', readFile }).source,
    'credentials-file',
  )
  assert.equal(
    resolveApiKey({ configured: 'short', env: {}, credentialsPath: '/creds.yaml', readFile }).source,
    'credentials-file',
  )
})

/* -------------------------------------------------------- 响应解析 */

test('解析官方余额响应', () => {
  assert.deepEqual(parseBalanceResponse(GOOD_RESPONSE), {
    isAvailable: true,
    infos: [{ currency: 'CNY', totalBalance: 110, grantedBalance: 10, toppedUpBalance: 100 }],
  })
  assert.deepEqual(parseBalanceResponse({ balance_infos: [] }), { isAvailable: null, infos: [] })
})

test('响应形状不对时返回 null；缺字段按 0 处理且不产生 NaN', () => {
  assert.equal(parseBalanceResponse(null), null)
  assert.equal(parseBalanceResponse('nope'), null)
  assert.equal(parseBalanceResponse({}), null, '缺 balance_infos')
  assert.equal(parseBalanceResponse({ balance_infos: 'nope' }), null)

  const partial = parseBalanceResponse({ balance_infos: [{ currency: 'USD', total_balance: 'x' }] })
  assert.deepEqual(partial.infos[0], { currency: 'USD', totalBalance: 0, grantedBalance: 0, toppedUpBalance: 0 })
  assert.ok(Number.isFinite(partial.infos[0].totalBalance))
})

/* ------------------------------------------------------- 读取器 */

/** 造一个可控的假 fetch。 */
function makeFetch(payload, options = {}) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url, init })
    if (options.throwError === true) throw new Error('network down')
    const status = options.status ?? 200
    return { ok: status >= 200 && status < 300, status, json: async () => payload }
  }
  return { impl, calls }
}

test('读取器：成功拉取、带上 Authorization、缓存生效、force 跳过缓存', async () => {
  const fetchStub = makeFetch(GOOD_RESPONSE)
  let clock = 1_000
  const reader = createBalanceReader({
    env: { DEEPSEEK_API_KEY: KEY },
    fetchImpl: fetchStub.impl,
    now: () => clock,
    cacheMs: 1_000,
    errorCacheMs: 100,
  })

  const first = await reader.read()
  assert.equal(first.configured, true)
  assert.equal(first.source, 'env')
  assert.equal(first.isAvailable, true)
  assert.equal(first.error, null)
  assert.equal(first.infos[0].totalBalance, 110)
  assert.equal(first.fetchedAt, 1_000)
  assert.equal(fetchStub.calls.length, 1)
  assert.equal(fetchStub.calls[0].url, BALANCE_ENDPOINT)
  assert.equal(fetchStub.calls[0].init.headers.Authorization, `Bearer ${KEY}`)
  assert.ok(!JSON.stringify(first).includes(KEY), '快照里绝不能出现 Key 本身')

  // 缓存命中：不再请求
  clock += 500
  await reader.read()
  assert.equal(fetchStub.calls.length, 1)

  // 过期：重新请求
  clock += 600
  await reader.read()
  assert.equal(fetchStub.calls.length, 2)

  // force：跳过缓存
  await reader.read(true)
  assert.equal(fetchStub.calls.length, 3)
})

test('读取器：HTTP 错误与网络异常都变成可读状态，而不是抛异常', async () => {
  const http = makeFetch({}, { status: 500 })
  const r1 = createBalanceReader({ env: { DEEPSEEK_API_KEY: KEY }, fetchImpl: http.impl, now: () => 0 })
  const snap1 = await r1.read()
  assert.equal(snap1.configured, true)
  assert.equal(snap1.infos.length, 0)
  assert.match(snap1.error, /HTTP 500/)
  assert.ok(!JSON.stringify(snap1).includes(KEY))

  const boom = makeFetch(null, { throwError: true })
  const r2 = createBalanceReader({ env: { DEEPSEEK_API_KEY: KEY }, fetchImpl: boom.impl, now: () => 0 })
  const snap2 = await r2.read()
  assert.match(snap2.error, /请求失败/)

  // 响应不是合法 JSON
  const badJson = createBalanceReader({
    env: { DEEPSEEK_API_KEY: KEY },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json') } }),
    now: () => 0,
  })
  assert.match((await badJson.read()).error, /不是合法 JSON/)
})

test('读取器：没配置 Key 时完全不发请求', async () => {
  const fetchStub = makeFetch(GOOD_RESPONSE)
  const reader = createBalanceReader({ env: {}, fetchImpl: fetchStub.impl, now: () => 0 })
  const snapshot = await reader.read()
  assert.equal(snapshot.configured, false)
  assert.equal(snapshot.source, null)
  assert.deepEqual(snapshot.infos, [])
  assert.equal(snapshot.error, null)
  assert.equal(fetchStub.calls.length, 0, '未配置时绝不应该发请求')
})

test('读取器：失败结果只缓存很短时间，接口恢复后能自愈', async () => {
  let clock = 0
  let fail = true
  const impl = async () => {
    if (fail) throw new Error('network down')
    return { ok: true, status: 200, json: async () => GOOD_RESPONSE }
  }
  const reader = createBalanceReader({
    env: { DEEPSEEK_API_KEY: KEY },
    fetchImpl: impl,
    now: () => clock,
    cacheMs: 10_000,
    errorCacheMs: 100,
  })

  assert.match((await reader.read()).error, /请求失败/)
  // 失败缓存期内不再重试
  clock += 50
  assert.match((await reader.read()).error, /请求失败/)
  // 超过失败缓存期就重试，这次成功
  fail = false
  clock += 100
  const recovered = await reader.read()
  assert.equal(recovered.error, null)
  assert.equal(recovered.infos[0].totalBalance, 110)
})

/* ------------------------------------------------------- 续航预估 */

test('续航预估：日均、可用天数与耗尽日期', () => {
  const runway = estimateRunway([1, 1, 1, 1, 1, 1, 1], 10, 7)
  assert.ok(Math.abs(runway.avgDaily - 1) < 1e-12)
  assert.ok(Math.abs(runway.days - 10) < 1e-9)
  assert.match(runway.depletionDate, /^\d{4}-\d{2}-\d{2}$/)

  // 没有用量 → 不给天数（而不是 Infinity）
  assert.deepEqual(estimateRunway([0, 0, 0, 0, 0, 0, 0], 10, 7), { avgDaily: 0, days: null, depletionDate: null })
  // 没有余额 → 不给天数
  assert.deepEqual(estimateRunway([1], 0, 7), { avgDaily: 1, days: null, depletionDate: null })
  // 负数与 NaN 不计入
  const dirty = estimateRunway([2, -5, Number.NaN, 2], 8, 4)
  assert.ok(Math.abs(dirty.avgDaily - 1) < 1e-12)
  // 窗口截断
  assert.ok(Math.abs(estimateRunway([2, 2, 2, 2, 2, 2, 2, 2], 8, 2).avgDaily - 2) < 1e-12)
})
