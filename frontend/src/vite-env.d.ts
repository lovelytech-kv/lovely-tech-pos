/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string
  readonly VITE_API_TIMEOUT_MS?: string
  readonly VITE_DISCOVERY_TIMEOUT_MS?: string
  readonly VITE_LOCAL_PROBE_TIMEOUT_MS?: string
  readonly VITE_SERVER_START_TIMEOUT_MS?: string
  readonly VITE_SERVER_RETRY_INTERVAL_MS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  /** Injected by the Tauri shell (Chunk 33): 'SERVER' or 'CLIENT'. */
  __LTPOS_ROLE__?: string
}
