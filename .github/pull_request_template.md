## What and why

## Checklist

- [ ] `make check` passed
- [ ] Intents in `intent/` are updated together with the code and tests (`plerosis which <paths>`, then `plerosis check --run`)
- [ ] For UI changes: `npm --prefix apps/web run e2e:layout` passed
- [ ] README's feature list still matches the UI (the queue lives in the top-bar popover; the Create form is docked on the right and one-way)
- [ ] No secrets, `.env` values, model weights or files from `local/` or `models/` are included
