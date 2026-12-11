// Link-preview tags need absolute URLs, so they are added only when the build
// knows its public address (VITE_SITE_URL, passed by deploy/deploy.sh). The
// card image is linked with ?v=<content hash> so a changed card is refetched.
/** Stands in index.html where the tags go; replaced at build (empty without a site URL). */
export const PREVIEW_MARKER = "%VESTRY_PREVIEW_TAGS%";

export function previewTags(siteUrl: string | undefined, cardHash: string): string {
  const site = (siteUrl ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[^/\s"<>]+$/.test(site)) return "";
  const image = `${site}/og.jpg?v=${cardHash}`;
  return [
    `<link rel="canonical" href="${site}/" />`,
    `<meta property="og:url" content="${site}/" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:image" content="${image}" />`,
  ].join("\n    ");
}
