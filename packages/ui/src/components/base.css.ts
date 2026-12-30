/**
 * Element defaults for full web pages. The plugin bundle leaves them out, because Obsidian
 * owns the elements of its own window.
 * @packageDocumentation
 */

/** Page reset, body background and default type for a document that the design system owns. */
export const WEB_BASE_CSS = `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:radial-gradient(ellipse at 58% -40%,var(--vw-ice),transparent 57%),var(--vw-bg);background-attachment:fixed;color:var(--vw-fg);min-height:100dvh;font:var(--vw-text-base)/1.45 var(--vw-font-sans);letter-spacing:-.012em;-webkit-font-smoothing:antialiased}
button,input,select,textarea{font:inherit;color:inherit;letter-spacing:inherit}
h1,h2,h3,p,dl,dd,ul,ol{margin:0}
ul,ol{padding:0;list-style:none}
h1{font-size:var(--vw-text-h1);letter-spacing:-.048em;line-height:1.15}
h2{font-size:var(--vw-text-h2);letter-spacing:-.035em}
@media (max-width:700px){h2{font-size:18px}}
h3{font-size:var(--vw-text-lg);letter-spacing:-.02em}
b,strong{font-weight:600}
small{color:var(--vw-muted);font-size:var(--vw-text-sm)}
time,code{font:var(--vw-text-sm)/1.55 var(--vw-font-mono)}
a{color:var(--vw-accent)}
[hidden]{display:none!important}`;
