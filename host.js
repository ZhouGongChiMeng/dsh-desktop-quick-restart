/**
 * Quick restart · Host half.
 *
 * The caption-bar button asks this route for a restart. Two rules decide what
 * happens next: the user must confirm in the page, and a running turn defers
 * the restart until every live agent is idle again.
 *
 * The relaunch itself must survive the application: the helper this process
 * spawns lives inside the Desktop process tree, so killing the app also kills
 * it. A short-lived helper therefore only asks Windows Management
 * Instrumentation to create the real worker, which runs outside that tree and
 * performs the stop-then-start.
 */
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const ROUTE_PATH = '/quick-restart-api'
const LOG_FILE = join(tmpdir(), 'quick-restart.log')
const WORKER_FILE = join(tmpdir(), 'quick-restart-worker.ps1')
const IMAGE_BASE_NAME = 'DeepSeek Harness'
const IDLE_CONFIRMATIONS = 3

/** Quote one value for a single-quoted PowerShell literal. */
function psLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

export function relaunchScript(executable) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$log = ${psLiteral(LOG_FILE)}`,
    `$exe = ${psLiteral(executable)}`,
    'function Write-Log([string]$text) { Add-Content -LiteralPath $log -Value ((Get-Date -Format o) + " " + $text) }',
    'if (-not (Test-Path -LiteralPath $exe)) {',
    `  $owner = Get-Process -Name ${psLiteral(IMAGE_BASE_NAME)} | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1`,
    '  if ($owner) { $exe = $owner.Path }',
    '}',
    'if (-not (Test-Path -LiteralPath $exe)) { Write-Log "aborted: executable not found"; exit 1 }',
    '$image = Split-Path -Leaf $exe',
    '$base = [System.IO.Path]::GetFileNameWithoutExtension($image)',
    'Write-Log ("worker awake for " + $image)',
    'Start-Sleep -Milliseconds 1200',
    '& taskkill.exe /IM $image /F | Out-Null',
    '# Wait for the process tree and its single-instance lock to disappear before relaunching.',
    '$deadline = (Get-Date).AddSeconds(20)',
    'while ((Get-Date) -lt $deadline) {',
    '  if (-not (Get-Process -Name $base)) { break }',
    '  Start-Sleep -Milliseconds 200',
    '}',
    'Start-Sleep -Milliseconds 300',
    'if (Test-Path -LiteralPath $exe) {',
    '  Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe)',
    '  Write-Log "application started"',
    '} else { Write-Log "launch skipped: executable missing" }',
  ].join('\r\n')
}

/** Ask WMI for a process outside the Desktop job object, so the app's death does not end it. */
function startWorkerThroughWmi(executable) {
  writeFileSync(WORKER_FILE, relaunchScript(executable), 'utf8')
  const commandLine = `conhost.exe --headless powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "& '${WORKER_FILE}'"`
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psLiteral(commandLine)} }`,
    'if ($result.ReturnValue -ne 0) { exit 9 }',
    'exit 0',
  ].join('; ')
  const child = spawn(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { stdio: 'ignore', windowsHide: true, cwd: dirname(executable) },
  )
  child.on('error', (error) => console.error('quick-restart: WMI launcher failed', error))
  child.unref()
  return child.pid
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024) {
        resolve({})
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        resolve(text === '' ? {} : JSON.parse(text))
      } catch {
        resolve({})
      }
    })
    req.on('error', () => resolve({}))
  })
}

/** Same-origin JSON guard: any local page can POST, but only with JSON and a matching Origin. */
function isTrustedCall(req) {
  const headers = req.headers ?? {}
  const contentType = String(headers['content-type'] ?? '').toLowerCase()
  if (!contentType.startsWith('application/json')) return false
  const origin = headers.origin
  // The Desktop shell forwards page requests without an Origin header and with its own cookie.
  if (origin === undefined || origin === '') return true
  try {
    return new URL(origin).host === String(headers.host ?? '')
  } catch {
    return false
  }
}

export function apply(ctx) {
  let pending = false
  let poller = null
  let idleStreak = 0

  /**
   * Agents whose Session has an open turn. This is a snapshot, so it also sees
   * a turn that started before this plugin loaded.
   */
  function runningAgents() {
    let agents
    let sessions
    try {
      agents = ctx.get('agents')
      sessions = ctx.get('sessions')
    } catch {
      return 0
    }
    if (agents === undefined || sessions === undefined) return 0
    let count = 0
    for (const agent of agents.list()) {
      const session = sessions.get(agent.id)
      if (session === undefined) continue
      try {
        if (agents.turnBoundaryOf(session).openTurnStartSeq !== null) count += 1
      } catch {
        /* an agent mid-teardown is not a reason to stay busy */
      }
    }
    return count
  }

  function restartNow() {
    if (process.platform !== 'win32') return
    try {
      startWorkerThroughWmi(process.execPath)
    } catch (error) {
      console.error('quick-restart: failed to start the worker', error)
    }
  }

  function stopPolling() {
    if (poller !== null) {
      clearInterval(poller)
      poller = null
    }
    idleStreak = 0
  }

  function pollUntilIdle() {
    if (poller !== null) return
    idleStreak = 0
    poller = setInterval(() => {
      if (!pending) {
        stopPolling()
        return
      }
      if (runningAgents() > 0) {
        idleStreak = 0
        return
      }
      idleStreak += 1
      if (idleStreak < IDLE_CONFIRMATIONS) return
      pending = false
      stopPolling()
      restartNow()
    }, 1000)
  }

  ctx.effect(() => () => stopPolling())

  ctx.inject(['webServer'], (httpCtx) => {
    ctx.effect(() => {
      let dispose = null
      try {
        dispose = httpCtx.webServer.register({
          kind: 'exact',
          path: ROUTE_PATH,
          auth: 'required',
          handler: async (req, res) => {
            const url = new URL(req.url ?? ROUTE_PATH, 'http://localhost')
            if (url.searchParams.get('probe') === '1') {
              sendJson(res, 200, {
                ok: true,
                platform: process.platform,
                executable: process.execPath,
                workerFile: WORKER_FILE,
                script: relaunchScript(process.execPath),
              })
              return
            }
            if (url.searchParams.get('state') === '1') {
              sendJson(res, 200, {
                ok: true,
                busy: runningAgents() > 0,
                pending,
                running: runningAgents(),
              })
              return
            }
            if (process.platform !== 'win32') {
              sendJson(res, 501, { ok: false, error: '只有 Windows 桌面端支持一键重启。' })
              return
            }
            if (req.method !== 'POST') {
              sendJson(res, 405, { ok: false, error: 'method not allowed' })
              return
            }
            if (!isTrustedCall(req)) {
              sendJson(res, 403, { ok: false, error: 'forbidden' })
              return
            }
            const body = await readJsonBody(req)
            if (body.action === 'cancel') {
              pending = false
              stopPolling()
              sendJson(res, 200, { ok: true, pending: false })
              return
            }
            if (body.action !== 'restart') {
              sendJson(res, 400, { ok: false, error: 'unknown action' })
              return
            }
            const running = runningAgents()
            if (running > 0) {
              pending = true
              pollUntilIdle()
              sendJson(res, 200, { ok: true, deferred: true, running })
              return
            }
            sendJson(res, 200, { ok: true, deferred: false })
            setTimeout(restartNow, 80)
          },
        })
      } catch (error) {
        console.error('quick-restart: route registration failed', error)
      }
      return () => {
        try {
          dispose?.()
        } catch (error) {
          console.error('quick-restart: route disposal failed', error)
        }
      }
    })
  })
}
