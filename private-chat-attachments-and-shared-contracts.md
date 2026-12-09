# Private chat attachments and related shared contracts

Updated 6 December 2026. Current shared contract: migrations `091`–`096`; Mobile application checkpoint `aeb088c`. Use this alongside [Chat, notifications and mentions](./chat-notifications-and-mentions.md), which covers the existing chat/request/receipt/mention APIs. [Poll posts](./poll-posts.md) and [Frequency invitations](./frequency-invitations.md) remain separate references.

## 1. Scope and authorization

- **One file per message**, optional caption, **1–10,485,760 bytes (10 MiB)**.
- Uploaded formats: JPEG, PNG, static WebP or supported unencrypted PDF. No video or other documents.
- Only **active accepted direct conversations** support attachments. First/pending message requests remain text-only.
- Use the **acting user's authenticated Supabase client**. Never use service-role access for user uploads, messages, downloads or receipts, including inside Next.js server routes.
- The server rechecks current consent, blocks, Business restrictions and account eligibility. Opening a picker does not preserve permission if these change.
- Published history remains readable under existing conversation access rules, including retained history after blocking. Unpublished files are not recipient-visible.

Use the Supabase URL, public client key and user session from the same target environment. The shared backend already defines these contracts. Do not create parallel tables, relax RLS or apply migrations from Web pages/actions. Missing APIs indicate an environment prerequisite.

## 2. Database and storage changes

| Change | Purpose |
| --- | --- |
| `chat_messages.message_type` | Non-null `text` or `attachment`, default `text`; existing message UUID/order/receipts remain. |
| `chat_message_attachments` | Reservation, validation and publication metadata; fields below. |
| Private `chat-attachments` bucket | Stores chat bytes independently of public feed media and private Frequency media. |
| Migrations `093`–`096` | Reservation/access → trusted inspection/cleanup → publication/payload → optional image dimensions/BlurHash. |

### `chat_message_attachments`

| Column | Type / meaning |
| --- | --- |
| `id` | UUID primary key, generated once by the client for this file operation. |
| `conversation_id` | UUID; owning direct conversation. |
| `message_id` | Nullable UUID; linked only when atomically published. Composite FK binds it to the same conversation. |
| `uploaded_by` | Nullable UUID; authenticated uploader, nullable for retained history after account deletion. |
| `kind` | `image` or `pdf`. |
| `file_name` | Display filename; 1–180 characters, without slash/backslash/control characters. |
| `content_type` | `image/jpeg`, `image/png`, `image/webp` or `application/pdf`. |
| `file_size` | Bigint byte count, bounded to 1–10,485,760; actual upload bytes, not the original pre-conversion photo size. |
| `storage_path` | Generated unique immutable text path. |
| `status` | `reserved`, `verified`, `published`, `cancelled` or `rejected`. |
| `created_at` | Server reservation time. |
| `expires_at` | Reservation expiry, within 15 minutes of creation. |
| `verified_at` | Nullable trusted verification time. |
| `published_at` | Nullable canonical publication time. |
| `cancelled_at` | Nullable cancellation time. |
| `sha256` | Nullable text; trusted digest required for verified/published files. Not a client-written attestation. |
| `width`, `height` | Nullable integers; validated uploaded-image dimensions, present as a pair when available. |
| `blurhash` | Nullable text; optional validated image placeholder hash. |

The table is lifecycle metadata, **not a direct client-write API**. Digest/status/timestamps are server-owned. Image dimensions are a validated pair (at most 40 million pixels); BlurHash is optional. Older rows can have null preview fields. The current send RPC publishes one file even though the table relationship can support future multiple attachments.

Use the reservation's generated `storage_path`, shaped as `<conversation UUID>/<attachment UUID>.<jpg|png|webp|pdf>`. The display filename is separate; never construct another path or use upsert.

Keep media contexts separate:

| Context | Reference |
| --- | --- |
| Global feed | Public `uploads/public-posts/<userId>/<filename>`. |
| Frequency post | Private `frequency-media`, stored as `frequency-media://<groupId>/<uploaderId>/<filename>`. |
| Chat | Private `chat-attachments`, referenced by canonical `storage_path`; no public URL. |

## 3. Send flow: reserve → upload → verify → publish

### A. Create one operation and reserve

Generate `attachmentId` and `messageId` once using `crypto.randomUUID()`. Retain both IDs, exact file/caption and transfer state for retries. Validate/sanitize the selected file; if image preparation changes its bytes/format, reserve the prepared file's actual name, MIME and size. Caption limit is 2,000 Unicode code points (`Array.from(caption).length`).

```ts
const { data: reservation, error } = await supabase.rpc(
  'chat_reserve_attachment',
  {
    p_conversation_id: conversationId,
    p_attachment_id: attachmentId,
    p_file_name: displayName,
    p_content_type: uploadFile.type,
    p_file_size: uploadFile.size,
  },
);
if (error) throw error;
```

Require returned ID/conversation/uploader/file identity to match the operation. Reservation is not a message; it must not create recipient UI, unread or notification activity.

### B. Upload bytes

Use a browser TUS client with these settings:

| Setting | Value |
| --- | --- |
| Hosted endpoint | `https://<project-ref>.storage.supabase.co/storage/v1/upload/resumable` |
| Chunk size | `6 * 1024 * 1024` bytes |
| Metadata | `bucketName: 'chat-attachments'`, `objectName: reservation.storage_path`, `contentType: uploadFile.type`, `cacheControl: '0'` |
| Authorization | Current initiating user's bearer token; `x-upsert: false`; public client key where required. |
| Resume state | Account/session/operation-scoped; use `storeFingerprintForResuming: false` unless implementing equivalent isolated storage. Never reuse another account's resume URL. |
| Creation | `uploadDataDuringCreation: true`; keep the resumable URL within the same operation. |

Only trust the configured project's HTTPS upload/resume URLs. Obtain a current token before requests and stop if the initiating account/session changes. Wire genuine byte progress, cancellation, success and failure; do not copy Mobile's Expo/native file adapters. Supabase's [resumable upload guide](https://supabase.com/docs/guides/storage/uploads/resumable-uploads) describes browser TUS; keep immutable chat paths rather than enabling upsert from generic examples.

### C. Verify the uploaded file

```ts
const { data: auth, error: authError } = await supabase.auth.getSession();
if (authError || !auth.session) throw new Error('Sign in again to continue.');

const response = await fetch(
  `${supabaseUrl}/functions/v1/verify-chat-attachment`,
  {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${auth.session.access_token}`,
      apikey: supabasePublicKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ attachmentId }),
    signal: operationAbortController.signal,
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
  },
);
const result = await response.json();
if (!response.ok) throw new Error(result.error || 'CHAT_ATTACHMENT_FAILED');
if (result.id !== attachmentId || result.status !== 'verified') {
  throw new Error('CHAT_ATTACHMENT_FAILED');
}
```

These examples assume an operation controller checks account/session validity before and after each await. `getSession()` forwards a token; the verifier independently validates Auth, reservation/access, actual bounded bytes, supported structure/size and digest. It may add image geometry/BlurHash. It does not send the message.

Do not call internal inspection/cleanup RPCs, set `verified` yourself, or bypass rejection with a privileged proxy. Verification runs inside Supabase, with no external scanner/server. It is structural inspection, **not an antivirus guarantee**; an encrypted/malformed/unsupported PDF may open in a reader and still be rejected.

Browser Origin must match the target project's server-side `AUTH_WEB_URL`. Configure local/preview environments deliberately; do not disable CORS checks or expose server secrets to work around a mismatch.

### D. Publish

```ts
if (Array.from(caption).length > 2000) {
  throw new Error('Captions can contain up to 2,000 characters.');
}
const { data: message, error: sendError } = await supabase.rpc(
  'chat_send_attachment',
  {
    p_conversation_id: conversationId,
    p_message_id: messageId,
    p_attachment_id: attachmentId,
    p_caption: caption, // '' is valid.
  },
);
if (sendError) throw sendError;
```

The RPC rechecks permission, verified identity/digest, expiry and object presence, then atomically creates the message/order and links the attachment. Reconcile the optimistic bubble by the returned message UUID, including matching realtime arrivals. Only publication enters the normal message/receipt/unread/notification pipeline.

### E. Retry or cancel

| Existing state | Action |
| --- | --- |
| `reserved` | Continue the same upload. If its completion is uncertain, try verification first; on `CHAT_ATTACHMENT_NOT_UPLOADED`, reconcile/resume that immutable upload. |
| `verified` | Skip reupload/reinspection; publish before expiry. |
| `published` | Retry `chat_send_attachment` with the original matching message UUID/caption to reconcile; do not reupload/reverify. |
| Rejected/cancelled/expired | Stop reusing that reservation; offer a new explicit file selection where currently eligible. |

A lost response must not create a fresh UUID or duplicate message. Changing file/caption under the same identity causes `CHAT_RETRY_MISMATCH`; preserve exact retry payloads.

To abandon an unpublished reservation, abort the transfer and call:

```ts
const { error } = await supabase.rpc('chat_cancel_attachment', {
  p_attachment_id: attachmentId,
});
if (error) throw error;
```

Remove only the unsent local entry. Cancellation cannot delete a published message. Scope all work to actor/sign-in generation/conversation; logout or account change must cancel requests, ignore late completions and clear private display URLs. Persistent outbox recovery across reloads is not supplied by this contract.

## 4. Message payload and rendering

Use authorized history/publication APIs such as `chat_list_messages` and `chat_send_attachment`; never call the private `chat_message_payload` helper or reconstruct privileged joins.

```ts
type AttachmentView = {
  id: string;
  kind: 'image' | 'pdf';
  file_name: string;
  content_type: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
  file_size: number;
  storage_path: string;
  width: number | null;
  height: number | null;
  blurhash: string | null;
};

type MessageView = {
  id: string;
  conversation_id: string;
  message_order: string; // Decimal bigint, never round through Number.
  sender_id: string | null;
  request_id: string | null;
  created_at: string;
  message_type: 'text' | 'attachment';
  body: string;
  caption: string | null;
  attachments: AttachmentView[];
};
```

- Text messages retain existing behavior and an empty attachments array.
- For attachment messages, render the file and actual `caption`. Empty/visually blank caption means no caption text.
- Projected `body` can contain `Photo`/`PDF` when the stored caption is blank, preserving older clients and inbox snippets. Do not display that fallback as a fake caption or duplicate it alongside `caption`.
- Keep `message_order` as a decimal string; compare with BigInt. Files do not get separate message ordering or receipts. Nullable authors retain Deleted account behavior.

## 5. Private viewing and previews

Download using the current user's Storage authorization:

```ts
const { data: blob, error } = await supabase.storage
  .from('chat-attachments')
  .download(attachment.storage_path);
if (error) throw error;
const displayUrl = URL.createObjectURL(blob);
// Use in an account-scoped image/PDF viewer.
// URL.revokeObjectURL(displayUrl) when that viewer/cache no longer needs it.
```

Use cancellation/no-store options supported by the installed client, or the same-project authenticated Storage endpoint. See Supabase's [private download API](https://supabase.com/docs/reference/javascript/storage-from-download). Validate canonical path/conversation before fetching. Any Next.js server download route must preserve caller authorization and private/no-store responses.

Never use `getPublicUrl`, JWT-bearing URLs, a service-role download fallback or shared CDN/service-worker caching for these files. Object URLs are temporary presentation handles; do not save them in messages. Revoke them after active viewers/renderers finish and on account changes.

**Images:** reserve a bounded frame from validated width/height and optionally display the server BlurHash (current format: 28 characters, 4×3 components). Null metadata needs a bounded fallback, not an error. Keep that frame stable while fading into the image. Preserve the visible preview while full-quality content loads; avoid cover-to-contain first-open flashes. No server thumbnail/low-resolution Storage derivative exists. Mobile normalizes suitable photos to max 2048 longest side/JPEG quality 0.88, so upload size can be smaller than the untouched gallery original; equivalent browser preparation is separate client work.

**PDFs:** first-page previews are locally generated; the API has no PDF thumbnail URL/column/bucket. Web needs its own authorized browser renderer if showing a preview. A preview failure falls back to filename/size/PDF icon and Open, without failing the sent message. Open for reading first, with explicit download fallback when needed; sharing/uploading elsewhere is not the default. Do not send private PDFs to an external conversion service or describe an internal cache fetch as a saved user download.

## 6. UI, errors and existing messaging behavior

Show one optimistic attachment entry: real upload progress → indeterminate verification/publication spinner → canonical timestamp/ticks. Keep long captions within the attachment/card width. Match loading geometry and preserve usable previews; respect reduced motion. Previously loaded runtime chat state should refresh quietly rather than repeatedly replacing the composer/history with skeletons.

| Condition | UI response |
| --- | --- |
| Network/uncertain result | Preserve IDs/state and allow retry/reconciliation. |
| `CHAT_ATTACHMENT_NOT_UPLOADED` | Resume/reconcile complete upload before publication. |
| `CHAT_ATTACHMENT_REJECTED` | Friendly unsupported/unverified file message; dismiss and choose another photo or unencrypted supported PDF. |
| Expired/not ready | Refresh status; stop the stale operation and require a new explicit selection when appropriate. |
| `CHAT_RETRY_MISMATCH` | Reconcile original operation; never loop with changed payload. |
| Read-only/Business/access failure | Refresh restrictions and remove prohibited send actions, preserving authorized history. |
| Generic unavailable/auth failure | Reconcile access/session; neither assume success nor declare permanent corruption. Never replay under another account. |

Do not expose raw exceptions, endlessly retry definitive rejection, auto-send on mount, or delete canonical messages when dismissing failed local entries.

Delivered acknowledges the **message payload**, not all file bytes or PDF opening. ACK the message UUID, not the attachment UUID. Read still requires incoming content visible in a focused accepted chat, with no 400-ms dwell; background fetch is not Read. Unread remains a conversation count. Do not add per-file notifications or independent unread changes.

Background OS pushes remain name/activity-only without private captions/URLs. Foreground accepted-chat previews use the existing caption/readable fallback and same-conversation suppression. Mobile native background delivery/grouping is not automatically implemented by a browser banner.

## 7. Related changes to retain

**People Search (`091`–`092`):** authenticated name/company search is bounded and server-filtered, including both block directions and account eligibility. No full-directory download. Query length <=80; limit 1–50, default 20; retain the returned `next_cursor` unchanged.

```ts
const { data, error } = await supabase.rpc('search_people', {
  p_query: nameQuery,
  p_limit: 20,
  p_after_name: previousCursor?.name ?? null,
  p_after_id: previousCursor?.id ?? null,
});
if (error) throw error;
```

`users.username` and legacy keys remain for compatibility but are not collected, matched or used as display fallbacks. Do not introduce username entry or substitute private email identity.

**Blocking/requests:** A blocking B keeps B's name/avatar in authorized chat history/header; B sees A as Blocked user. Both remain excluded from People Search. Preserve history, remove prohibited sends and update state without identity flicker. Unblock does not restore consent or reset the 72-hour cooldown or the second-decline limit. Eligible first contact/post-unblock entry shows information plus Send message request before the one-text-message composer. Second same-direction decline auto-blocks, with optional Report spam/Close.

**Mentions/comments:** public and private Frequency suggestions remain member-only; global mentions use eligible names. Edits notify only first-time recipients, not unchanged/remove-readded ones. Ordinary comment and comment-mention notification opens highlight the exact authorized comment. Foreground activity banners share deduplication. Keep suggestion overlays outside input layout, bound them above the keyboard where needed, and keep tall-post comment inputs reachable. Full unchanged contracts are in the linked original document.

**Cleanup:** server-owned, no extra Next.js cron. Reservations expire within 15 minutes plus a 5-minute cleanup grace; orphan objects have a 24-hour grace; published history is excluded. Cancel through the user RPC, never delete `storage.objects` directly or expose cleanup/service-role/provider keys in `NEXT_PUBLIC_*`. Shared SQL/environment provisioning is separate from page work.

## 8. Essential checks

1. Web ↔ Mobile photo/PDF sends, with/without caption; one canonical message despite realtime/retry overlap.
2. No attachment action before acceptance; block/Business change during upload prevents publication and preserves history.
3. Size boundaries, MIME/byte mismatch, unsupported/encrypted PDF and terminal failure dismissal.
4. Interrupted upload and lost verification/publication responses; matching IDs resume without duplicate sends.
5. Null geometry/BlurHash, long captions, first-open image fit, preview-to-full transition, PDF preview fallback and Open/download.
6. Recipient cannot fetch unpublished files; outsiders cannot fetch published private files; account changes cancel/clear stale work.
7. Existing text/history pagination, message receipts, unread and notification privacy stay correct.
8. Name-only search/block parity, first/post-unblock request actions and scoped mention/comment notification behavior.

Implementation references: `services/chatAttachmentService.js`, `services/chatAttachmentTus.js`, `utils/chatAttachments.js`, migrations 093–096 and `supabase/functions/verify-chat-attachment`. Mobile native viewer/modules are platform references, not dependencies to copy into Next.js.
