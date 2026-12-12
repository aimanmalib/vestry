// Where the app's `/koios/<network>` path is forwarded (Vite dev and preview
// servers; deploy/nginx/default.conf repeats these for the hosted build).
// Kept free of browser code so vite.config.ts can import it.
export const KOIOS_UPSTREAMS = {
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
} as const;
