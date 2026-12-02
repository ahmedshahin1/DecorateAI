# JSON API (session cookie auth; reusable by a future Expo app)

| Method | Path | Body / query | Returns |
| --- | --- | --- | --- |
| GET | `/api/rooms/:roomId/state?v=versionId` | | room, images, versions, current (items, variants, budget), messages, jobs, usage, ai |
| POST | `/api/rooms/:roomId/images` | multipart `file` | `{id}` |
| POST | `/api/rooms/:roomId/chat` | `{text, idempotencyKey}` | `{reply, intent, versionId?, jobId?, alternatives?}` |
| GET | `/api/designs/:versionId?itemId=&direction=cheaper|premium|any` | | `{alternatives}` |
| POST | `/api/designs/:versionId` | `{action: replace|remove|add|variant|quantity|render|share|revoke_share, ...}` | `{versionId}` / `{jobId}` / `{token}` |
| GET | `/api/products?q=&role=&currency=` | | `{products}` (approved, in market) |
| GET | `/api/files/room/:imageId[?thumb=1]`, `/api/files/design/:versionId` | | image (authorised) |
| GET | `/api/out/:productId[?v=variantId]` | | 302 to the stored official URL + click event |
| GET | `/api/share/:token/image` | | shared render (valid, unrevoked links only) |

| GET/POST | `/api/merchant/:orgId/price-list` | GET template · POST multipart `{file, currency, mode: preview|apply}` | plan summary, problems / written |
| POST | `/api/saved/:productId` | | `{saved}` toggle |
| DELETE | `/api/files/room/:imageId` | | `{deleted}` (owner only) |

Errors: `{error}` with 401/402 (credits)/404 (not found or not allowed)/409/413/415/422/429/500.
