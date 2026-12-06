// Host-half test: drives apply() through a stub DSH context with a fake `rust-anything mcp`
// (tests/fixtures/fake-mcp-cli.mjs). No DSH running, no rust-anything binary, no network.
//
//   node tests/hosttest.mjs
//
// Covers: the four ra_* tools, the MCP client starting with the plugin and registering
// mcp__rust_anything__<tool> entries with the server's own schemas, the tool surface switching the
// registry without a restart, the rendered output of an MCP tool, a real tool call, isError
// propagation, and the child being stopped when the plugin unloads.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const FIXTURE = path.join(HERE, 'fixtures', 'fake-mcp-cli.mjs')

const failures = []
const pass = (name, detail = '') => console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`)
const fail = (name, detail) => {
  failures.push(`${name}: ${detail}`)
  console.log(`  FAIL ${name} — ${detail}`)
}
const check = (name, condition, detail = '') => (condition ? pass(name, detail) : fail(name, detail || 'condition false'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitUntil(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await sleep(50)
  }
  return false
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ra-host-'))
const installDir = path.join(tmp, 'plugin-data')
const projectDir = path.join(tmp, 'app')

// A fake project: TypeScript at the root, one bridged crate, a whole-app recording.
fs.mkdirSync(path.join(projectDir, 'rust', 'fuzzy-rs', 'src'), { recursive: true })
fs.mkdirSync(path.join(projectDir, 'rust', 'app-cases'), { recursive: true })
fs.writeFileSync(path.join(projectDir, 'package.json'), '{"name":"app"}')
fs.writeFileSync(path.join(projectDir, 'tsconfig.json'), '{}')
fs.writeFileSync(path.join(projectDir, 'rust', 'fuzzy-rs', 'rust-anything.json'), JSON.stringify({
  schema: 'rust-anything/bridge@1',
  unit: 'src/fuzzy.ts',
  language: 'typescript',
  kind: 'napi',
  crate_name: 'fuzzy-rs',
  exports: [{ name: 'fuzzyScore' }, { name: 'rank' }],
  js_only: [{ name: 'parse' }],
  batches: [],
}))
fs.writeFileSync(path.join(projectDir, 'rust', 'fuzzy-rs', 'src', 'port.rs'), '// stubs\n')
fs.writeFileSync(path.join(projectDir, 'rust', 'fuzzy-rs', 'cases.jsonl'), '{"fn":"fuzzyScore"}\n{"fn":"rank"}\n{"fn":"rank"}\n')
fs.writeFileSync(path.join(projectDir, 'rust', 'app-cases', 'cli-001.toml'), 'args = ["--help"]\n')
fs.writeFileSync(path.join(projectDir, 'rust', 'app-cases', 'cli-002.toml'), 'args = ["build"]\n')

const host = await import(pathToFileURL(path.join(PKG, 'host', 'index.js')).href)

const sessionWithDir = { id: 'fake-session' }
const fakeWorkingDirectory = { get: (session) => (session === sessionWithDir ? 'C:\\work\\from-session' : null) }
const registry = new Map()
// The registration options are where the per-session gate lives, so they are captured separately.
const toolOptions = new Map()
const registeredCommands = new Map()
const routes = new Map()
const promptSections = new Map()
const registeredSkills = []
const cleanups = []
const ctx = {
  tools: {
    register: (definition, options) => {
      if (registry.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`)
      registry.set(definition.name, definition)
      toolOptions.set(definition.name, options)
      return () => {
        registry.delete(definition.name)
        toolOptions.delete(definition.name)
      }
    },
  },
  effect: (fn) => {
    const disposer = fn()
    if (typeof disposer === 'function') cleanups.push(disposer)
    return disposer
  },
  inject: (deps, cb) => {
    // The plugin injects `workingDirectory` to learn the Session's directory, `webServer` to mount
    // its management routes and `systemPrompt` to publish the server's own instructions. All three
    // are stubbed so the whole host half runs without a Harness.
    if (!Array.isArray(deps)) return
    if (deps.includes('workingDirectory')) cb({ workingDirectory: fakeWorkingDirectory })
    if (deps.includes('systemPrompt')) {
      cb({
        systemPrompt: {
          getSectionOrder: (name) => (name === 'MCP_SERVERS' ? 3100 : 0),
          section: (section) => {
            promptSections.set(section.name, section)
            return () => promptSections.delete(section.name)
          },
        },
        effect: (fn) => fn(),
      })
    }
    if (deps.includes('skills')) {
      cb({
        skills: {
          register: (skill) => {
            registeredSkills.push(skill)
            return () => {
              const at = registeredSkills.indexOf(skill)
              if (at >= 0) registeredSkills.splice(at, 1)
            }
          },
        },
        effect: (fn) => fn(),
      })
    }
    if (deps.includes('commands')) {
      cb({
        commands: {
          register: (definition) => {
            registeredCommands.set(definition.name, definition)
            return () => registeredCommands.delete(definition.name)
          },
        },
        effect: (fn) => fn(),
      })
    }
    if (deps.includes('webServer')) {
      cb({
        webServer: {
          register: (route) => {
            routes.set(route.path, route.handler)
            return () => routes.delete(route.path)
          },
        },
        effect: (fn) => fn(),
      })
    }
  },
}

const mcpNames = () => [...registry.keys()].filter((name) => name.startsWith('mcp__rust_anything__'))
const mcpTool = (name) => registry.get(`mcp__rust_anything__${name}`)

try {
  const pluginConfig = {
    installDir,
    projectDir,
    installSkillOnBoot: false,
    cliPath: process.execPath,
    mcpArgs: [FIXTURE],
  }
  host.apply(ctx, pluginConfig)

  check('five ra_* tools registered', ['ra_status', 'ra_cli', 'ra_install', 'ra_surface', 'ra_bootstrap'].every((name) => registry.has(name)), [...registry.keys()].filter((n) => n.startsWith('ra_')).join(','))

  // No bridge.json yet: the surface is `all`, so every tool the fake lists is registered.
  const up = await waitUntil(() => mcpNames().length === 17, 10_000)
  check('MCP client starts with the plugin and registers every listed tool', up, `${mcpNames().length} registered`)
  // The per-session gate. Every registration carries the same step-time condition, so a session
  // that never switched the plugin on is handed no tools at all, and switching one session on
  // leaves every other session exactly as it was.
  const enabledSession = 'session-on'
  {
    const ungated = [...toolOptions.keys()].filter((name) => !(toolOptions.get(name) && typeof toolOptions.get(name).when === 'function'))
    check('every registered tool carries the session condition', toolOptions.size > 0 && ungated.length === 0, ungated.join(',') || `${toolOptions.size} gated`)
    const gate = toolOptions.get('ra_status') ? toolOptions.get('ra_status').when : null
    check('a session that never switched it on is refused', typeof gate === 'function' && gate({ agent: { id: 'session-off' } }) === false)
    host.setSessionEnabled(pluginConfig, enabledSession, true)
    check('only the session that asked is admitted', gate({ agent: { id: enabledSession } }) === true && gate({ agent: { id: 'session-off' } }) === false)
    check('the choice is durable', JSON.parse(fs.readFileSync(path.join(installDir, 'sessions.json'), 'utf8')).sessions[enabledSession] !== undefined)
    const command = registeredCommands.get('rust-anything')
    check('/rust-anything is registered', Boolean(command) && /on or off/i.test(command.description), command ? command.description : 'none')
    const on = command.handler({ agent: { id: 'session-cmd' }, rawInput: 'on', attachments: [], signal: new AbortController().signal })
    check('the command switches exactly one session on', on.kind === 'success' && host.isSessionEnabled(pluginConfig, 'session-cmd') && !host.isSessionEnabled(pluginConfig, 'session-off'), on.text)
    const off = command.handler({ agent: { id: 'session-cmd' }, rawInput: 'off', attachments: [], signal: new AbortController().signal })
    check('the command switches it off again', off.kind === 'success' && !host.isSessionEnabled(pluginConfig, 'session-cmd'), off.text)
    const bad = command.handler({ agent: { id: 'session-cmd' }, rawInput: 'whoops', attachments: [], signal: new AbortController().signal })
    check('an unknown argument is refused', bad.kind === 'error')
  }

  // The server's own instructions are the migration method; dropping them leaves a toolbox with no
  // procedure, so they must reach the system prompt rather than the floor — and only for a session
  // that can actually call the tools.
  {
    const section = promptSections.get('mcp:rust-anything')
    const body = section && typeof section.text === 'function' ? section.text({ scope: { id: enabledSession } }) : ''
    check('the MCP instructions reach the system prompt', /fake method: profile/.test(body), body ? body.slice(0, 60) : 'no section')
    check('the section sits where MCP servers belong', section && section.order === 3100 && section.interpolate === false, section ? `${section.order}/${section.interpolate}` : 'no section')
    check('the section warns against the CLI fallback', /ra_install or ra_status/.test(body))
    check('a session that cannot call the tools is not told about them', section.text({ scope: { id: 'session-off' } }) === '')
  }
  // The skill is registered on the Harness rather than only copied to disk, so an upgraded plugin
  // cannot leave a stale skill behind and an uninstalled one cannot leave a ghost.
  {
    const skill = registeredSkills.find((entry) => entry.name === 'rust-anything')
    check('the workflow skill is registered on the Harness', Boolean(skill), registeredSkills.map((entry) => entry.name).join(',') || 'none')
    check('the registered skill carries the packaged body', Boolean(skill) && /Migration to Rust with rust-anything/.test(skill.content))
    check('the registered skill keeps the dsh preamble', Boolean(skill) && skill.content.startsWith('<!-- dsh-rust-anything:'))
    check('the registered skill has a description and a source', Boolean(skill) && skill.description.length > 20 && skill.source === 'bundled')
  }

  const analyze = mcpTool('analyze')
  check('tool name carries the documented prefix', Boolean(analyze) && analyze.name === 'mcp__rust_anything__analyze')
  check('the server schema is passed through', analyze && analyze.parameters && analyze.parameters.type === 'object' && analyze.parameters.properties.crate)
  check('read-only tools say so', analyze && /read-only/.test(analyze.description || ''), analyze && analyze.description)
  check('a long timeout is declared', analyze && analyze.timeoutMs >= 60_000, `${analyze && analyze.timeoutMs}`)

  const rendered = analyze.output.render({}, { ok: true, content: [{ type: 'text', text: 'hello from rust-anything' }] })
  check('render emits the server text', rendered.length === 1 && rendered[0].text === 'hello from rust-anything')

  const called = await analyze.execute({ root: '.' })
  check('calling an MCP tool reaches the server', called.ok === true && /called analyze/.test(called.content[0].text), called.content[0].text.slice(0, 50))

  const failedRender = mcpTool('record').output.render({}, { ok: false, content: [{ type: 'text', text: 'record failed: no crate' }] })
  check('a failed call is rendered with a leading note', failedRender.length === 2 && /failed/.test(failedRender[0].text))

  const status = await registry.get('ra_status').execute({})
  check('ra_status sees the running client', status.mcp.running === true && status.mcp.serverVersion === '9.9.9', JSON.stringify({ running: status.mcp.running, version: status.mcp.serverVersion }))
  check('ra_status counts 17/17 tools', status.mcp.total === 17 && status.mcp.visible === 17, `${status.mcp.visible}/${status.mcp.total}`)
  check('ra_status reads the bridged crate', status.project.crates.length === 1 && status.project.crates[0].cases === 3)
  check('ra_status sees the whole-app recording', status.project.app && status.project.app.cases === 2)
  check('ra_status renders text', /MCP:/.test(registry.get('ra_status').output.render({}, status)[0].text))

  const plan = await registry.get('ra_surface').execute({ surface: 'plan' })
  check('ra_surface plan shrinks the registry to 5', mcpNames().length === 5 && plan.mcp.visible === 5, `${mcpNames().length}`)
  check('plan hides record/build/gate', !mcpTool('record') && !mcpTool('build') && !mcpTool('gate'))
  check('plan hides a tool added after 2.1.0', !mcpTool('go'))
  check('plan keeps analyze/bridge/refresh/profile/map', ['analyze', 'bridge', 'refresh', 'profile', 'map'].every((name) => Boolean(mcpTool(name))))
  check('bridge.json persisted the tier', JSON.parse(fs.readFileSync(path.join(installDir, 'bridge.json'), 'utf8')).preset === 'plan')

  const hot = await registry.get('ra_surface').execute({ surface: 'hot' })
  check('ra_surface hot keeps the hot-path loop', ['analyze', 'profile', 'go', 'bench'].every((name) => Boolean(mcpTool(name))), mcpNames().join(','))
  check('hot hides the whole-app tools', !mcpTool('app_lift') && !mcpTool('app_record') && !mcpTool('record'))
  // This server has no enable/disable/report/rules, which is the point: a curated name a CLI lacks
  // simply never matches instead of breaking the tier.
  check('a hot tool this server lacks is just absent', !mcpTool('rules') && hot.mcp.visible === 4, `${hot.mcp.visible}`)

  const port = await registry.get('ra_surface').execute({ surface: 'port' })
  check('ra_surface port grows to every listed tool', mcpNames().length === 17 && port.mcp.visible === 17, `${mcpNames().length}`)
  // The regression this rewrite exists for: `go` is in no name list anywhere, so only
  // annotation-driven tiering can put it in the daily tier.
  check('a tool the server adds later reaches the port tier', Boolean(mcpTool('go')))
  const recordResult = await mcpTool('record').execute({ crate: 'rust/fuzzy-rs' })
  check('isError comes back as ok:false through the registry', recordResult.ok === false && recordResult.structuredContent.code === 'NO_CRATE')

  const off = await registry.get('ra_surface').execute({ surface: 'off' })
  check('ra_surface off removes every MCP tool', mcpNames().length === 0 && off.mcp.visible === 0)
  check('ra_* tools survive "off"', registry.has('ra_status') && registry.has('ra_cli'))

  const readBack = await registry.get('ra_surface').execute({})
  check('ra_surface reads back the surface', readBack.surface === 'off')

  let complained = null
  try {
    await registry.get('ra_surface').execute({ surface: 'everything' })
  } catch (error) {
    complained = String(error && error.message ? error.message : error)
  }
  check('ra_surface rejects an unknown tier', Boolean(complained) && /unknown surface/.test(complained), complained || 'no error raised')

  // ra_bootstrap: with a CLI that is not rust-anything, `doctor --json` fails, so pass ids
  // explicitly — the dry run then describes exactly what a real run would execute.
  const dry = await registry.get('ra_bootstrap').execute({ ids: ['cargo', 'cc', 'agents', 'mcp server'], dryRun: true, mirror: 'official' })
  const dryIds = dry.items.map((item) => `${item.id}:${item.action}`).join(',')
  // The plan describes the machine it runs on, so assert the *rule* rather than one machine's state:
  // an ok check stays untouched, an uninstallable one is skipped, anything else gets a command.
  const plannedActions = Object.fromEntries(dry.items.map((item) => [item.id, item]))
  check('the dry run says so', dry.dryRun === true)
  check('every planned item has a known action', dry.items.every((item) => ['ok', 'install', 'skip', 'unknown', 'fixpath'].includes(item.action)), dryIds)
  check('cargo is ready, on-PATH-only, or planned through rustup-init', (() => {
    const item = plannedActions.cargo
    if (!item) return false
    if (item.action === 'ok' || item.action === 'fixpath') return true
    return item.action === 'install' && /rustup-init/.test(item.command || '')
  })(), `cargo:${plannedActions.cargo && plannedActions.cargo.action}`)
  check('cc is ready, planned, or reported unknown', (() => {
    const item = plannedActions.cc
    if (!item) return false
    if (item.action === 'ok' || item.action === 'unknown') return true
    return item.action === 'install' && /winget|BuildTools/.test(item.command || '')
  })(), `cc:${plannedActions.cc && plannedActions.cc.action}`)

  check('ra_bootstrap never installs agents', dry.items.some((item) => item.id === 'agents' && item.action === 'skip'))
  check('ra_bootstrap dry run touches nothing', !fs.existsSync(path.join(installDir, 'cache')))
  // ---- DSH_HOME ---------------------------------------------------------------------------
  {
    const saved = process.env.DSH_HOME
    const custom = path.join(tmp, 'ra-home')
    process.env.DSH_HOME = custom
    // A fresh module instance: DEFAULT_ROOT is computed at import time.
    const fresh = await import(`${pathToFileURL(path.join(PKG, 'host', 'index.js')).href}?dshHome=1`)
    check('DSH_HOME decides the install root', fresh.installRoot({}) === path.join(custom, 'plugins-data', 'rust-anything'), fresh.installRoot({}))
    check('an explicit installDir still wins', fresh.installRoot({ installDir: path.join(tmp, 'explicit') }) === path.join(tmp, 'explicit'))
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
  // The env card decides per row from `installable` + `suggested`; newer CLI builds emit one row
  // per agent target, and an exact-name map left them looking installable.
  const decorated = host.decorateDoctorChecks([
    { name: 'Claude Code mcp', status: 'missing' },
    { name: 'Gemini CLI mcp', status: 'missing' },
    { name: 'cargo', status: 'missing' },
  ], {})
  check('agent targets render as not-installable', decorated.filter((c) => c.name.includes('CLI') || c.name.startsWith('Claude')).every((c) => c.installable === false && c.suggested === 'skip'), JSON.stringify(decorated.map((c) => [c.name, c.suggested])))
  check('a real toolchain stays installable', decorated.find((c) => c.name === 'cargo').suggested !== 'skip')
  // ---- path handling ---------------------------------------------------------------------
  const base = path.join(tmp, 'app')
  check('a relative path becomes absolute', host.absolutizePath('rust/foo-rs', base) === path.join(base, 'rust', 'foo-rs'))
  check('an absolute path is left alone', host.absolutizePath(path.join(base, 'x'), base) === path.join(base, 'x'))
  check('a URL is never touched', host.absolutizePath('https://example.com/a', base) === 'https://example.com/a')
  check('a bare crate name is kept when nothing exists', host.absolutizePath('nope-rs', base, true) === 'nope-rs')
  check('a crate name under rust/ resolves to the folder', host.absolutizePath('fuzzy-rs', base, true) === path.join(base, 'rust', 'fuzzy-rs'))
  const toolArgs = host.normalizeToolArgs({ root: '.', crate: 'fuzzy-rs', count: 5 }, base)
  check('tool args normalise root', toolArgs.root === base, toolArgs.root)
  check('tool args resolve a crate name that exists under rust/', toolArgs.crate === path.join(base, 'rust', 'fuzzy-rs'), toolArgs.crate)
  const elsewhere = path.join(tmp, 'other-repo')
  const outArgs = host.normalizeToolArgs({ root: elsewhere, unit: 'x.ts', out: 'rust/x-rs' }, base)
  check('a relative out follows the project root, not the session', outArgs.out === path.join(elsewhere, 'rust', 'x-rs'), outArgs.out)
  check('non-path args survive', toolArgs.count === 5)
  const cliArgs = host.normalizeCliArgs(['build', 'rust/fuzzy-rs', '--quiet'], base)
  check('ra_cli rewrites the crate argument', cliArgs[1] === path.join(base, 'rust', 'fuzzy-rs'), cliArgs[1])
  check('ra_cli leaves other subcommands alone', host.normalizeCliArgs(['analyze', '.'], base)[1] === '.')
  check('the session directory wins over process.cwd()', host.resolveBaseDir({}, { agent: { session: sessionWithDir } }) === 'C:\\work\\from-session')
  check('projectDir is the fallback', host.resolveBaseDir({ projectDir: 'C:\\configured' }, {}) === 'C:\\configured')
  // ---- HTTP routes: auth fence, surface switch, cancel -----------------------------------
  const callRoute = (pathname, options = {}) => {
    const handler = routes.get(pathname.split('?')[0])
    if (!handler) throw new Error(`route not registered: ${pathname}`)
    const { method = 'GET', headers = {}, body } = options
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? '' : JSON.stringify(body)
      const req = {
        method,
        url: pathname,
        headers,
        on(event, cb) {
          if (event === 'data' && payload) setImmediate(() => cb(Buffer.from(payload)))
          if (event === 'end') setImmediate(() => cb())
          return req
        },
        destroy() {},
      }
      const res = {
        statusCode: 0,
        writeHead(status) { this.statusCode = status },
        end(chunk) {
          let parsed = null
          try { parsed = chunk ? JSON.parse(chunk) : null } catch { parsed = null }
          resolve({ status: this.statusCode, body: parsed })
        },
      }
      Promise.resolve(handler(req, res)).catch(reject)
    })
  }

  check('six routes are registered', routes.size === 6, [...routes.keys()].join(','))

  const loopback = { host: '127.0.0.1:5173' }
  // The token file is what makes the page reachable from a browser; a version of createHttpAuth wrote
  // to an undefined path inside a silent catch for weeks, so assert the file itself.
  {
    const { createHttpAuth } = await import(pathToFileURL(path.join(PKG, 'host', 'http-util.js')).href)
    const tokenFile = path.join(tmp, 'home', 'plugins-data', 'rust-anything', 'http.token')
    const auth = createHttpAuth({}, {}, tokenFile)
    const written = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : ''
    check('the bearer token lands on disk', written === auth.token && /^[0-9a-f]{64}$/.test(written), tokenFile)
  }
  const tokenReply = await callRoute('/rust-anything/api/token', { headers: loopback })
  check('the token route answers on loopback without a bearer', tokenReply.status === 200 && /^[0-9a-f]{64}$/.test(tokenReply.body.token || ''), `status ${tokenReply.status}`)
  const token = tokenReply.body.token
  const auth = { ...loopback, authorization: `Bearer ${token}` }

  check('status without a bearer is 401', (await callRoute('/rust-anything/api/status', { headers: loopback })).status === 401)
  check('status with a wrong bearer is 401', (await callRoute('/rust-anything/api/status', { headers: { ...loopback, authorization: 'Bearer deadbeef' } })).status === 401)
  check('a non-loopback Host is refused', (await callRoute('/rust-anything/api/status', { headers: { host: 'evil.example:80', authorization: `Bearer ${token}` } })).status === 403)

  const statusReply = await callRoute('/rust-anything/api/status', { headers: auth })
  check('status with the bearer is 200', statusReply.status === 200 && statusReply.body.ok === true, `status ${statusReply.status}`)
  check('status reports the configured root', statusReply.body.root === installDir)
  check(
    'the page knows it has no session directory',
    ['cwd', 'projectDir', 'explicit'].includes(statusReply.body.projectSource),
    `projectSource=${statusReply.body.projectSource}`,
  )

  const surfaceGet = await callRoute('/rust-anything/api/surface', { headers: auth })
  check('surface GET carries the live tool counts', surfaceGet.status === 200 && surfaceGet.body.mcpTools && surfaceGet.body.mcpTools.total === 17, JSON.stringify(surfaceGet.body.mcpTools))

  const surfacePost = await callRoute('/rust-anything/api/surface', { method: 'POST', headers: auth, body: { surface: 'plan' } })
  check('surface POST applies the tier', surfacePost.status === 200 && surfacePost.body.surface === 'plan' && mcpNames().length === 5, `${surfacePost.body.surface}, ${mcpNames().length} tools`)

  const badSurface = await callRoute('/rust-anything/api/surface', { method: 'POST', headers: auth, body: { surface: 'everything' } })
  check('surface POST rejects an unknown tier', badSurface.status === 400)

  // The chip and the page are drawn inside one session, and the tier is process-wide while the gate
  // is not: every read has to say which session it is speaking for, or every session is told the
  // same story about a number that now differs per session.
  {
    const stranger = 'session-stranger'
    const closed = await callRoute(`/rust-anything/api/surface?session=${stranger}`, { headers: auth })
    check('a session that never switched it on is shown zero tools', closed.status === 200 && closed.body.session.enabled === false && closed.body.admitted === 0 && closed.body.session.gated === true, JSON.stringify(closed.body.session))

    const open = await callRoute(`/rust-anything/api/surface?session=${enabledSession}`, { headers: auth })
    check('an enabled session is shown the registered tools', open.body.session.enabled === true && open.body.admitted === 5, `admitted ${open.body.admitted}, ${mcpNames().length} registered`)

    const toggled = await callRoute(`/rust-anything/api/surface?session=${stranger}`, { method: 'POST', headers: auth, body: { session: stranger, enabled: true } })
    check('the chip can switch one session on', toggled.status === 200 && toggled.body.session.enabled === true && toggled.body.admitted === 5, JSON.stringify(toggled.body.session))

    const untouched = await callRoute('/rust-anything/api/surface?session=session-nobody', { headers: auth })
    check('switching one session on leaves the others closed', untouched.body.session.enabled === false && untouched.body.admitted === 0)

    const offAgain = await callRoute(`/rust-anything/api/surface?session=${stranger}`, { method: 'POST', headers: auth, body: { session: stranger, enabled: false } })
    check('the chip can switch it off again', offAgain.body.session.enabled === false && offAgain.body.admitted === 0)

    const noBody = await callRoute('/rust-anything/api/surface', { method: 'POST', headers: auth, body: {} })
    check('an empty surface body is still rejected', noBody.status === 400)

    const statusForSession = await callRoute(`/rust-anything/api/status?session=${enabledSession}`, { headers: auth })
    check('the status route reports that session', statusForSession.status === 200 && statusForSession.body.session && statusForSession.body.session.enabled === true && statusForSession.body.session.id === enabledSession, JSON.stringify(statusForSession.body.session))
  }

  const cancelReply = await callRoute('/rust-anything/api/bootstrap', { method: 'POST', headers: auth, body: { cancel: true } })
  check('cancel answers 200 even with nothing running', cancelReply.status === 200 && cancelReply.body.cancelled === true, `status ${cancelReply.status}`)

  const boardReply = await callRoute('/rust-anything/api/board', { headers: auth })
  check('the board route answers', boardReply.status === 200)
  // Unloading the plugin must stop the child process it owns.
  const clientState = (await registry.get('ra_status').execute({})).mcp.client
  check('the client reports a pid while running', clientState && Number.isInteger(clientState.pid), JSON.stringify(clientState && clientState.pid))
  for (const dispose of cleanups.splice(0).reverse()) {
    try { dispose() } catch { /* ignore */ }
  }
  await sleep(300)
  check('unload stops the MCP client', mcpNames().length === 0)
} catch (error) {
  fail('host tools', String(error && error.stack ? error.stack : error))
} finally {
  for (const dispose of cleanups.splice(0)) {
    try { dispose() } catch { /* ignore */ }
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* leave it */ }
}

console.log('')
if (failures.length === 0) {
  console.log('hosttest: all checks passed')
  process.exit(0)
}
console.log(`hosttest: ${failures.length} failure(s)`)
for (const failure of failures) console.log(`  - ${failure}`)
process.exit(1)