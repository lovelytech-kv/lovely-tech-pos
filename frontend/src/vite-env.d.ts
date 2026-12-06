/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string
  readonly VITE_API_TIMEOUT_MS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  /** Injected by the Tauri shell (Chunk 33): 'SERVER' or 'CLIENT'. */
  __LTPOS_ROLE__?: string
}
