# Private Companies board themes

The original board is the default. Themes only affect the Companies view.
Keep personal designs outside the checkout, on the manager under
`SM_DATA_DIR/themes/<id>/theme.json`. The normal data directory is
`~/.session-manager`. Use `~/.session-manager-dev` and port 7410 for development.
No worker installation or rebuild is needed. Anyone with owner access to the
manager can read installed themes and artwork. Keep secrets out of them.

## Create a package

Choose a directory name such as `example-board`. Use up to 48 lowercase ASCII
letters, digits and hyphens, starting with a letter. The name `default` is reserved.
Save a UTF-8 JSON file up to 8 KiB. For example, this is a complete manifest.

```json
{
  "name": "Example",
  "font": "system",
  "shape": "rounded",
  "compact": false,
  "heading": "Task board",
  "labels": { "todo": "Next up" },
  "colors": {
    "bg": "#f3f6fa", "surface": "#ffffff", "surface-2": "#e7edf4",
    "border": "#b8c7da", "text": "#172940", "muted": "#475b72",
    "accent": "#15549a", "accent-text": "#ffffff",
    "todo": "#4671a4", "doing": "#bd7317", "review": "#9062af", "done": "#277656"
  }
}
```

- Supply all twelve colors in six-digit hexadecimal form. Check text contrast on both surfaces.
- Choose `system`, `condensed` or `mono` for font and `square`, `rounded` or `pill` for shape.
- The optional heading and optional status labels accept up to 64 characters each.
  Use the four status keys from the palette. The standard status remains visible.
- To show local artwork, add `"logo": true` and place a small `logo.png` (up to 128 KiB)
  alongside the manifest. The banner displays it at 64 by 64 pixels.
- The manager reads up to 24 valid packages. Links, scripts, custom CSS and remote
  assets are unsupported. Use ordinary directories and files.

## Select a theme

Open a company or project and expand **Appearance** in the task toolbar.
Choose a theme for **All boards**, **Company** or **Project**. Changes apply immediately
and are remembered in this browser. **Inherit** uses the broader setting.
**Default** explicitly restores the original appearance at that level.

Reopen Companies or reload after changing files. A missing or invalid selection falls
back to the original board. With no valid packages the appearance control is hidden.
