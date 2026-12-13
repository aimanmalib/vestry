/// <reference types="vite/client" />

declare const __BUILD_SHA__: string;

interface ImportMetaEnv {
  readonly VITE_CARDANO_NETWORK?: string;
  readonly VITE_DEMETER_API_KEY?: string;
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_BLOCKFROST_URL?: string;
  readonly VITE_YACI_URL?: string;
  readonly VITE_KOIOS_URL?: string;
  readonly VITE_EXPLORER_URL?: string;
}
