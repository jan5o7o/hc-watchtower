// Omarchy's own themes, for the easter egg behind the picker's "theme" label.
//
// Omarchy (DHH's Arch + Hyprland setup) ships 23 themes as colour files —
// `themes/<slug>/colors.toml` in basecamp/omarchy, MIT. They are *not* in the
// scheme list: that list is curated and pinned at ten a side, and a hidden shelf
// of twenty-three is not a menu. This is a shelf you find by tapping the label
// three times.
//
// Two shapes in the source data, both kept honest here rather than rewritten:
//
// - **named** (jade-horse, last-horizon, lupine, solitude, starship) already
//   carries Base24's vocabulary: `background`, `lighter_background`, `selection`,
//   `muted`, `dark_foreground`, `foreground`, `light_foreground`,
//   `bright_foreground`, and the eight accent names. These map slot for slot, and
//   the file states its own `mode`.
// - **ansi** (the other eighteen) is a terminal palette: `background`,
//   `foreground`, and `color0`–`color15`. Mapping it needs three decisions, all of
//   them visible in the data below:
//   1. `base02` is ANSI's *bright black* (color8), not `selection_background` —
//      terminal selection colours are deliberately vivid, and `base02` here is the
//      muted wash, the border and the hover surface. A theme's bright selection as
//      a border is a glare.
//   2. `base0D` (the app's primary) is the theme's `accent`, the colour Omarchy
//      itself uses for highlights, falling back to `color4` blue.
//   3. ANSI has no orange slot, so `base09` takes `color9` (bright red) — in many
//      of these themes that is the same hex as `base08`, which is what the theme
//      actually says. `base0F` takes `color11`.
//   The mode is then the background's lightness (`< 0.35` is dark), which agrees
//   with every named theme that states its own.
//
// Colours are copied, never mixed. `omarchy.test.ts` pins the shape (16 slots,
// unique ids, no collision with the curated list) and that every palette's mark
// clears 3:1 after the usual fallback rule.

import type { Scheme } from './themes';

/**
 * The wallpaper each theme ships, one per theme (`themes/<slug>/backgrounds`,
 * basecamp/omarchy, MIT repo — the art belongs to whoever made it; the login
 * screen credits Omarchy). Downscaled to 1280 × 720 and re-encoded at q0.7 here,
 * because they arrive as 5 K webp/jpg originals: 1.8 MB for all twenty-three, and
 * only the chosen theme's file is ever fetched.
 */
export function omarchyWallpaper(id: string): string | null {
  const slug = id.startsWith('omarchy-') ? id.slice('omarchy-'.length) : '';
  if (!slug || !OMARCHY[id]) return null;
  return `/omarchy/${slug}.jpg`;
}

/**
 * Omarchy's typography is **global, not per theme** — no theme carries a font. Its
 * base packages install `ttf-jetbrains-mono-nerd-basic`, so JetBrains Mono is the
 * terminal font of every Omarchy, and it is OFL-1.1 and on Google Fonts, which is
 * why the app can carry it (one 31 KB variable woff2, latin subset) instead of
 * asking a third party at runtime.
 */
export const OMARCHY_MONO_STACK =
  "\"JetBrains Mono Web\", ui-monospace, SFMono-Regular, Menlo, Consolas, \"Liberation Mono\", monospace";

/** Nothing in this table is in `SCHEMES`: the picker must not list it. */
export const OMARCHY: Record<string, Scheme> = {
  "omarchy-catppuccin-latte": { label: "Catppuccin Latte", mode: "light",
    p: {"base00":"#eff1f5","base01":"#bcc0cc","base02":"#acb0be","base03":"#acb0be","base04":"#5c5f77","base05":"#4c4f69","base06":"#6c6f85","base07":"#6c6f85","base08":"#d20f39","base09":"#d20f39","base0A":"#df8e1d","base0B":"#40a02b","base0C":"#179299","base0D":"#1e66f5","base0E":"#ea76cb","base0F":"#df8e1d"} },
  "omarchy-catppuccin": { label: "Catppuccin", mode: "dark",
    p: {"base00":"#1e1e2e","base01":"#45475a","base02":"#585b70","base03":"#585b70","base04":"#bac2de","base05":"#cdd6f4","base06":"#a6adc8","base07":"#a6adc8","base08":"#f38ba8","base09":"#f38ba8","base0A":"#f9e2af","base0B":"#a6e3a1","base0C":"#94e2d5","base0D":"#89b4fa","base0E":"#f5c2e7","base0F":"#f9e2af"} },
  "omarchy-ethereal": { label: "Ethereal", mode: "dark",
    p: {"base00":"#060b1e","base01":"#3c486d","base02":"#6d7db6","base03":"#6d7db6","base04":"#f99957","base05":"#ffcead","base06":"#ffcead","base07":"#ffcead","base08":"#ed5b5a","base09":"#faaaa9","base0A":"#e9bb4f","base0B":"#92a593","base0C":"#a3bfd1","base0D":"#7d82d9","base0E":"#c89dc1","base0F":"#f7dc9c"} },
  "omarchy-everforest": { label: "Everforest", mode: "dark",
    p: {"base00":"#2d353b","base01":"#475258","base02":"#475258","base03":"#475258","base04":"#d3c6aa","base05":"#d3c6aa","base06":"#d3c6aa","base07":"#d3c6aa","base08":"#e67e80","base09":"#e67e80","base0A":"#dbbc7f","base0B":"#a7c080","base0C":"#83c092","base0D":"#7fbbb3","base0E":"#d699b6","base0F":"#dbbc7f"} },
  "omarchy-flexoki-light": { label: "Flexoki Light", mode: "light",
    p: {"base00":"#fffcf0","base01":"#dad8ce","base02":"#100f0f","base03":"#100f0f","base04":"#b7b5ac","base05":"#100f0f","base06":"#cecdc3","base07":"#cecdc3","base08":"#d14d41","base09":"#d14d41","base0A":"#d0a215","base0B":"#879a39","base0C":"#3aa99f","base0D":"#205ea6","base0E":"#ce5d97","base0F":"#d0a215"} },
  "omarchy-gruvbox": { label: "Gruvbox", mode: "dark",
    p: {"base00":"#282828","base01":"#3c3836","base02":"#3c3836","base03":"#3c3836","base04":"#d4be98","base05":"#d4be98","base06":"#d4be98","base07":"#d4be98","base08":"#ea6962","base09":"#ea6962","base0A":"#d8a657","base0B":"#a9b665","base0C":"#89b482","base0D":"#7daea3","base0E":"#d3869b","base0F":"#d8a657"} },
  "omarchy-hackerman": { label: "Hackerman", mode: "dark",
    p: {"base00":"#0b0c16","base01":"#3e4058","base02":"#6a6e95","base03":"#6a6e95","base04":"#85e1fb","base05":"#ddf7ff","base06":"#ddf7ff","base07":"#ddf7ff","base08":"#50f872","base09":"#85ff9d","base0A":"#50f7d4","base0B":"#4fe88f","base0C":"#7cf8f7","base0D":"#82fb9c","base0E":"#86a7df","base0F":"#a4ffec"} },
  "omarchy-jade-horse": { label: "Jade Horse", mode: "dark",
    p: {"base00":"#142620","base01":"#203b31","base02":"#2b5147","base03":"#64887b","base04":"#91ad9f","base05":"#dfede5","base06":"#bed6c9","base07":"#f0faf4","base08":"#d88d91","base09":"#d2ab8d","base0A":"#c5cc91","base0B":"#8bcbb1","base0C":"#86c7c5","base0D":"#96b7d0","base0E":"#b7a1c8","base0F":"#7e8970"} },
  "omarchy-kanagawa": { label: "Kanagawa", mode: "dark",
    p: {"base00":"#1f1f28","base01":"#090618","base02":"#727169","base03":"#727169","base04":"#c8c093","base05":"#dcd7ba","base06":"#dcd7ba","base07":"#dcd7ba","base08":"#c34043","base09":"#e82424","base0A":"#c0a36e","base0B":"#76946a","base0C":"#6a9589","base0D":"#7e9cd8","base0E":"#957fb8","base0F":"#e6c384"} },
  "omarchy-last-horizon": { label: "Last Horizon", mode: "dark",
    p: {"base00":"#0c0b0c","base01":"#0c0b0c","base02":"#584e51","base03":"#584e51","base04":"#584e51","base05":"#fafcfb","base06":"#cfd3cd","base07":"#e2dddc","base08":"#c38b7b","base09":"#c38b7b","base0A":"#6b5e73","base0B":"#87a9b0","base0C":"#a5a0b6","base0D":"#b59790","base0E":"#c4d8e2","base0F":"#6b5e73"} },
  "omarchy-lumon": { label: "Lumon", mode: "dark",
    p: {"base00":"#16242d","base01":"#1b2d40","base02":"#304860","base03":"#304860","base04":"#d6e2ee","base05":"#d6e2ee","base06":"#ffffff","base07":"#ffffff","base08":"#4d86b0","base09":"#73a6cb","base0A":"#6fa4c9","base0B":"#5e95bc","base0C":"#b4e4f6","base0D":"#8bc9eb","base0E":"#8bc9eb","base0F":"#9dcae5"} },
  "omarchy-lupine": { label: "Lupine", mode: "light",
    p: {"base00":"#fafafa","base01":"#f5f5f5","base02":"#d0d0d0","base03":"#9e9e9e","base04":"#757575","base05":"#212121","base06":"#424242","base07":"#000000","base08":"#c900c4","base09":"#026fde","base0A":"#026fde","base0B":"#4a2fd0","base0C":"#0c67de","base0D":"#3264eb","base0E":"#8a4ad7","base0F":"#013a6f"} },
  "omarchy-matte-black": { label: "Matte Black", mode: "dark",
    p: {"base00":"#121212","base01":"#333333","base02":"#8a8a8d","base03":"#8a8a8d","base04":"#bebebe","base05":"#bebebe","base06":"#ffffff","base07":"#ffffff","base08":"#d35f5f","base09":"#b91c1c","base0A":"#b91c1c","base0B":"#ffc107","base0C":"#bebebe","base0D":"#e68e0d","base0E":"#d35f5f","base0F":"#b90a0a"} },
  "omarchy-miasma": { label: "Miasma", mode: "dark",
    p: {"base00":"#222222","base01":"#000000","base02":"#666666","base03":"#666666","base04":"#d7c483","base05":"#c2c2b0","base06":"#d7c483","base07":"#d7c483","base08":"#685742","base09":"#685742","base0A":"#b36d43","base0B":"#5f875f","base0C":"#c9a554","base0D":"#78824b","base0E":"#bb7744","base0F":"#b36d43"} },
  "omarchy-nord": { label: "Nord", mode: "dark",
    p: {"base00":"#2e3440","base01":"#3b4252","base02":"#4c566a","base03":"#4c566a","base04":"#e5e9f0","base05":"#d8dee9","base06":"#eceff4","base07":"#eceff4","base08":"#bf616a","base09":"#bf616a","base0A":"#ebcb8b","base0B":"#a3be8c","base0C":"#88c0d0","base0D":"#81a1c1","base0E":"#b48ead","base0F":"#ebcb8b"} },
  "omarchy-retro-82": { label: "Retro 82", mode: "dark",
    p: {"base00":"#05182e","base01":"#303442","base02":"#134e5a","base03":"#134e5a","base04":"#a7c9c6","base05":"#f6dcac","base06":"#f6dcac","base07":"#f6dcac","base08":"#f85525","base09":"#f85525","base0A":"#e97b3c","base0B":"#028391","base0C":"#8cbfb8","base0D":"#faa968","base0E":"#3f8f8a","base0F":"#e97b3c"} },
  "omarchy-ristretto": { label: "Ristretto", mode: "dark",
    p: {"base00":"#2c2525","base01":"#72696a","base02":"#948a8b","base03":"#948a8b","base04":"#e6d9db","base05":"#e6d9db","base06":"#f1e5e7","base07":"#f1e5e7","base08":"#fd6883","base09":"#ff8297","base0A":"#f9cc6c","base0B":"#adda78","base0C":"#85dacc","base0D":"#f38d70","base0E":"#a8a9eb","base0F":"#fcd675"} },
  "omarchy-rose-pine": { label: "Rose Pine", mode: "light",
    p: {"base00":"#faf4ed","base01":"#f2e9e1","base02":"#9893a5","base03":"#9893a5","base04":"#575279","base05":"#575279","base06":"#575279","base07":"#575279","base08":"#b4637a","base09":"#b4637a","base0A":"#ea9d34","base0B":"#286983","base0C":"#d7827e","base0D":"#56949f","base0E":"#907aa9","base0F":"#ea9d34"} },
  "omarchy-solitude": { label: "Solitude", mode: "dark",
    p: {"base00":"#101315","base01":"#101315","base02":"#343d41","base03":"#4b4e55","base04":"#4b4e55","base05":"#cacccc","base06":"#cbc2be","base07":"#a5aeb4","base08":"#565d60","base09":"#de6145","base0A":"#d9dbdc","base0B":"#9fa5a9","base0C":"#707070","base0D":"#798186","base0E":"#aeaeae","base0F":"#c9c2b4"} },
  "omarchy-starship": { label: "Starship", mode: "dark",
    p: {"base00":"#1c1c1e","base01":"#2c2c2e","base02":"#3a3a3c","base03":"#8e8e93","base04":"#98989d","base05":"#f5f5f7","base06":"#fbfbfd","base07":"#ffffff","base08":"#ff5f4a","base09":"#ff6a3d","base0A":"#ffc27a","base0B":"#ff9f0a","base0C":"#a6dcef","base0D":"#8fb8de","base0E":"#ff8fa3","base0F":"#b8a99a"} },
  "omarchy-tokyo-night": { label: "Tokyo Night", mode: "dark",
    p: {"base00":"#1a1b26","base01":"#32344a","base02":"#444b6a","base03":"#444b6a","base04":"#787c99","base05":"#a9b1d6","base06":"#acb0d0","base07":"#acb0d0","base08":"#f7768e","base09":"#ff7a93","base0A":"#e0af68","base0B":"#9ece6a","base0C":"#449dab","base0D":"#7aa2f7","base0E":"#ad8ee6","base0F":"#ff9e64"} },
  "omarchy-vantablack": { label: "Vantablack", mode: "dark",
    p: {"base00":"#000000","base01":"#404040","base02":"#5c5c5c","base03":"#5c5c5c","base04":"#ececec","base05":"#ffffff","base06":"#ffffff","base07":"#ffffff","base08":"#a4a4a4","base09":"#a4a4a4","base0A":"#cecece","base0B":"#b6b6b6","base0C":"#b0b0b0","base0D":"#8d8d8d","base0E":"#9b9b9b","base0F":"#cecece"} },
  "omarchy-white": { label: "White", mode: "light",
    p: {"base00":"#ffffff","base01":"#c0c0c0","base02":"#c0c0c0","base03":"#c0c0c0","base04":"#000000","base05":"#000000","base06":"#000000","base07":"#000000","base08":"#2a2a2a","base09":"#2a2a2a","base0A":"#4a4a4a","base0B":"#3a3a3a","base0C":"#3e3e3e","base0D":"#6e6e6e","base0E":"#2e2e2e","base0F":"#4a4a4a"} },
};

