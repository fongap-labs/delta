/**
 * AppContainer process launch: create a per-user container profile with no
 * capabilities (so no `internetClient`) and start one child inside it. The
 * child's network access is denied by the operating system, which the Windows
 * ACL file sandbox cannot do with a restricted token alone.
 *
 * @module @deepseek-ai/dsh-win32-process/app-container
 */

import { requireKoffi, type Koffi } from './koffi.ts'

/** Native pointer as Koffi represents it. */
type Ptr = ReturnType<Koffi['pointer']>

/** HRESULT of a container profile that already exists; creation is idempotent. */
const HRESULT_ALREADY_EXISTS = -2147024713

/** `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES`. */
const SECURITY_CAPABILITIES_ATTRIBUTE = 0x00020009

/** `EXTENDED_STARTUPINFO_PRESENT`. */
const EXTENDED_STARTUPINFO_PRESENT = 0x00080000

/** Default wait for the confined child to exit. */
const DEFAULT_TIMEOUT_MS = 60_000

/** Win32 wait result for an expired timeout. */
const WAIT_TIMEOUT = 258

/** One launch request for {@link launchInAppContainer}. */
export interface AppContainerLaunchOptions {
  /** Command line passed to `CreateProcessW`, such as `pwsh.exe -Command ...`. */
  readonly commandLine: string
  /** Container profile name; launches of the same name share one container. Default `delta-sandbox`. */
  readonly profileName?: string
  /** How long to wait for the child to exit before failing. Default one minute. */
  readonly timeoutMs?: number
}

/** Koffi layouts and functions, resolved once on the first launch. */
interface AppContainerBindings {
  readonly startupInfoEx: ReturnType<Koffi['struct']>
  readonly processInformation: ReturnType<Koffi['struct']>
  readonly securityCapabilities: ReturnType<Koffi['struct']>
  ensureAppContainerProfile(name: string): void
  deriveAppContainerSid(name: string): Ptr
  sidToString(sid: Ptr): string
  initializeAttributeList(list: Ptr | null, size: Ptr): boolean
  updateSecurityCapabilities(list: Ptr, capabilities: Ptr): boolean
  createProcess(commandLine: string, startup: Ptr, info: Ptr): boolean
  wait(handle: Ptr, milliseconds: number): number
  exitCode(handle: Ptr): number
  closeHandle(handle: Ptr): void
}

let bindings: AppContainerBindings | undefined

/** Resolve the Win32 layouts and functions on first use. */
function appContainerBindings(): AppContainerBindings {
  if (bindings !== undefined) return bindings
  const koffi = requireKoffi()
  const kernel32 = koffi.load('kernel32.dll')
  const userenv = koffi.load('userenv.dll')
  const advapi32 = koffi.load('advapi32.dll')
  const PVOID = koffi.pointer('void')
  const PPVOID = koffi.pointer(PVOID)
  const STARTUPINFOW = koffi.struct('DSH_APPCONTAINER_STARTUPINFOW', {
    cb: 'uint32',
    lpReserved: koffi.pointer('uint16'),
    lpDesktop: koffi.pointer('uint16'),
    lpTitle: koffi.pointer('uint16'),
    dwX: 'uint32', dwY: 'uint32', dwXSize: 'uint32', dwYSize: 'uint32',
    dwXCountChars: 'uint32', dwYCountChars: 'uint32', dwFillAttribute: 'uint32', dwFlags: 'uint32',
    wShowWindow: 'uint16', cbReserved2: 'uint16',
    lpReserved2: koffi.pointer('uint8'), hStdInput: PVOID, hStdOutput: PVOID, hStdError: PVOID,
  })
  const SECURITY_CAPABILITIES = koffi.struct('DSH_APPCONTAINER_SECURITY_CAPABILITIES', {
    AppContainerSid: PVOID, Capabilities: PVOID, CapabilityCount: 'uint32', Reserved: 'uint32',
  })
  const STARTUPINFOEXW = koffi.struct('DSH_APPCONTAINER_STARTUPINFOEXW', {
    StartupInfo: STARTUPINFOW, lpAttributeList: PVOID,
  })
  const PROCESS_INFORMATION = koffi.struct('DSH_APPCONTAINER_PROCESS_INFORMATION', {
    hProcess: PVOID, hThread: PVOID, dwProcessId: 'uint32', dwThreadId: 'uint32',
  })
  const createProfile = userenv.func('__stdcall', 'CreateAppContainerProfile', 'int',
    ['str16', 'str16', 'str16', PVOID, 'uint32', PPVOID]) as unknown as (name: string, displayName: string, description: string, capabilities: null, count: number, sid: Ptr) => number
  const deriveSid = userenv.func('__stdcall', 'DeriveAppContainerSidFromAppContainerName', 'int',
    ['str16', PPVOID]) as unknown as (name: string, sid: Ptr) => number
  const convertSidToString = advapi32.func('__stdcall', 'ConvertSidToStringSidW', 'int',
    [PVOID, PPVOID]) as unknown as (sid: Ptr, text: Ptr) => number
  const initializeList = kernel32.func('__stdcall', 'InitializeProcThreadAttributeList', 'int',
    [PVOID, 'int', 'uint32', koffi.pointer('uint64')]) as unknown as (list: Ptr | null, count: number, flags: number, size: Ptr) => number
  const updateAttribute = kernel32.func('__stdcall', 'UpdateProcThreadAttribute', 'int',
    [PVOID, 'uint32', 'uint64', PVOID, 'uint64', PVOID, PVOID]) as unknown as (list: Ptr, flags: number, attribute: number, value: Ptr, size: number, previous: null, returned: null) => number
  const createProcessW = kernel32.func('__stdcall', 'CreateProcessW', 'int',
    ['str16', 'str16', PVOID, PVOID, 'int', 'uint32', PVOID, 'str16', koffi.pointer(STARTUPINFOEXW), koffi.pointer(PROCESS_INFORMATION)]) as unknown as (application: null, commandLine: string, processAttributes: null, threadAttributes: null, inheritHandles: number, flags: number, environment: null, currentDirectory: null, startup: Ptr, info: Ptr) => number
  const waitForSingleObject = kernel32.func('__stdcall', 'WaitForSingleObject', 'uint32',
    [PVOID, 'uint32']) as unknown as (handle: Ptr, milliseconds: number) => number
  const getExitCodeProcess = kernel32.func('__stdcall', 'GetExitCodeProcess', 'int',
    [PVOID, koffi.pointer('uint32')]) as unknown as (handle: Ptr, code: Ptr) => number
  const closeHandle = kernel32.func('__stdcall', 'CloseHandle', 'int', [PVOID]) as unknown as (handle: Ptr) => number
  const localFree = kernel32.func('__stdcall', 'LocalFree', PVOID, [PVOID]) as unknown as (memory: Ptr) => Ptr

  const ensureAppContainerProfile = (name: string): void => {
    const slot = koffi.alloc(PVOID, 1)
    const hr = createProfile(name, 'Delta sandbox', 'Network-isolated Delta child', null, 0, slot)
    koffi.free(slot)
    // A profile left by an earlier launch is reused: the container identity is stable per user.
    if (hr !== 0 && hr !== HRESULT_ALREADY_EXISTS) {
      throw new Error(`CreateAppContainerProfile failed: 0x${(hr >>> 0).toString(16)}`)
    }
  }
  const deriveAppContainerSid = (name: string): Ptr => {
    const slot = koffi.alloc(PVOID, 1)
    const hr = deriveSid(name, slot)
    const sid = koffi.decode(slot, PVOID)
    koffi.free(slot)
    if (hr !== 0) throw new Error(`DeriveAppContainerSidFromAppContainerName failed: 0x${(hr >>> 0).toString(16)}`)
    if (sid === null) throw new Error('DeriveAppContainerSidFromAppContainerName returned no container SID')
    return sid
  }
  const initializeAttributeList = (list: Ptr | null, size: Ptr): boolean =>
    initializeList(list, 1, 0, size) !== 0
  const updateSecurityCapabilities = (list: Ptr, capabilities: Ptr): boolean =>
    updateAttribute(list, 0, SECURITY_CAPABILITIES_ATTRIBUTE, capabilities, koffi.sizeof(SECURITY_CAPABILITIES), null, null) !== 0
  const createProcess = (commandLine: string, startup: Ptr, info: Ptr): boolean =>
    createProcessW(null, commandLine, null, null, 0, EXTENDED_STARTUPINFO_PRESENT, null, null, startup, info) !== 0

  bindings = {
    startupInfoEx: STARTUPINFOEXW,
    processInformation: PROCESS_INFORMATION,
    securityCapabilities: SECURITY_CAPABILITIES,
    ensureAppContainerProfile,
    deriveAppContainerSid,
    sidToString: (sid) => {
      const slot = koffi.alloc(PVOID, 1)
      try {
        if (convertSidToString(sid, slot) === 0) throw new Error(`ConvertSidToStringSidW failed: ${String(koffi.errno())}`)
        const text = koffi.decode(slot, PVOID)
        if (text === null) throw new Error('ConvertSidToStringSidW returned no text')
        // Koffi's str16 decode faults on a foreign wchar_t buffer; read code units instead.
        let value = ''
        for (const unit of koffi.decode(text, 'uint16', 184) as number[]) {
          if (unit === 0) break
          value += String.fromCharCode(unit)
        }
        localFree(text)
        return value
      } finally {
        koffi.free(slot)
      }
    },
    initializeAttributeList,
    updateSecurityCapabilities,
    createProcess,
    wait: waitForSingleObject,
    exitCode: (handle) => {
      const koffiNow = requireKoffi()
      const slot = koffiNow.alloc('uint32', 1)
      try {
        if (getExitCodeProcess(handle, slot) === 0) throw new Error(`GetExitCodeProcess failed: ${String(koffiNow.errno())}`)
        return koffiNow.decode(slot, 'uint32') as number
      } finally {
        koffiNow.free(slot)
      }
    },
    closeHandle: (handle) => { closeHandle(handle) },
  }
  return bindings
}

/**
 * String form of one container's SID, for file ACL grants beside
 * {@link launchInAppContainer}. Creates the container profile when absent.
 * @param profileName - container profile name shared with the launch. Default `delta-sandbox`.
 * @returns the SID in `S-1-15-2-...` form.
 */
export function appContainerSid(profileName = 'delta-sandbox'): string {
  if (process.platform !== 'win32') throw new Error('AppContainer is available only on Windows')
  const native = appContainerBindings()
  native.ensureAppContainerProfile(profileName)
  return native.sidToString(native.deriveAppContainerSid(profileName))
}

/**
 * Launch one child inside a zero-capability AppContainer and wait for it.
 * The container grants no capabilities, so the child has no network access
 * (no `internetClient`) and no ambient filesystem access beyond what the
 * system grants every app package. Creation is idempotent per profile name.
 * @param options - command line, container profile name, and wait timeout.
 * @returns the child's exit code.
 * @throws If the profile, attribute list, or process cannot be created, or the child outlives the timeout.
 */
export function launchInAppContainer(options: AppContainerLaunchOptions): number {
  if (process.platform !== 'win32') throw new Error('AppContainer is available only on Windows')
  const koffi = requireKoffi()
  const native = appContainerBindings()
  const profileName = options.profileName ?? 'delta-sandbox'
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  native.ensureAppContainerProfile(profileName)
  const sid = native.deriveAppContainerSid(profileName)

  const sizeSlot = koffi.alloc('uint64', 1)
  const list = (() => {
    native.initializeAttributeList(null, sizeSlot)
    const size = Number(koffi.decode(sizeSlot, 'uint64'))
    if (size === 0) throw new Error('InitializeProcThreadAttributeList reported no size')
    const allocated = koffi.alloc('uint8', size)
    if (!native.initializeAttributeList(allocated, sizeSlot)) {
      koffi.free(allocated)
      throw new Error(`InitializeProcThreadAttributeList failed: ${String(koffi.errno())}`)
    }
    return allocated
  })()
  const capabilities = koffi.alloc(native.securityCapabilities, 1)
  koffi.encode(capabilities, native.securityCapabilities, {
    AppContainerSid: sid, Capabilities: null, CapabilityCount: 0, Reserved: 0,
  })
  const startup = koffi.alloc(native.startupInfoEx, 1)
  const info = koffi.alloc(native.processInformation, 1)
  try {
    if (!native.updateSecurityCapabilities(list, capabilities)) {
      throw new Error(`UpdateProcThreadAttribute failed: ${String(koffi.errno())}`)
    }
    koffi.encode(startup, native.startupInfoEx, {
      StartupInfo: { cb: koffi.sizeof(native.startupInfoEx) }, lpAttributeList: list,
    })
    if (!native.createProcess(options.commandLine, startup, info)) {
      throw new Error(`CreateProcessW failed: ${String(koffi.errno())}`)
    }
    const process = koffi.decode(info, native.processInformation) as { hProcess: Ptr; hThread: Ptr }
    try {
      const waited = native.wait(process.hProcess, timeoutMs)
      if (waited === WAIT_TIMEOUT) throw new Error(`AppContainer child did not exit within ${String(timeoutMs)}ms`)
      return native.exitCode(process.hProcess)
    } finally {
      native.closeHandle(process.hThread)
      native.closeHandle(process.hProcess)
    }
  } finally {
    koffi.free(info)
    koffi.free(startup)
    koffi.free(capabilities)
    koffi.free(list)
    koffi.free(sizeSlot)
  }
}
