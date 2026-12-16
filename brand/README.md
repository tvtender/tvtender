# TV Tender logo

| File | Use |
| --- | --- |
| `logo-dark.svg` | Logo for dark backgrounds (light lettering). The app and tvtender.app use this one. |
| `logo-light.svg` | Logo for light backgrounds (dark lettering). |
| `logo-mono.svg` | One color (`currentColor`), for print or places that allow a single color. |
| `wordmark.svg` | The "TV Tender" lettering on its own (`currentColor`). |
| `icon.svg` | The house mark on its own, for 32 px and larger. |
| `icon-small.svg` | A heavier version of the mark for 16–24 px (browser tab). It is `src/app/icon.svg`. |
| `avatar.png` | 512 × 512, for the GitHub organization picture. |
| `social-preview.png` | 1280 × 640 link preview, for the repository's social preview and `site/img/og.png`. |

Colors: blue `#479ef5`, warm `#f5a524`, lettering `#f2f4f8` on dark or `#161a22` on light.

The lettering is Inter Bold (SIL Open Font License) turned into outlines, so no font file is needed.
`src/components/Brand.tsx` has the same shapes inline: change both together.
Keep clear space around the logo of at least the height of the house, and don't recolor, stretch or
rearrange it.
