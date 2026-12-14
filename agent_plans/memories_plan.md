# Memories implementation plan

## What we’re building

Memories is a private scrapbook for the two partners. Chat is organized around messages and the calendar is organized around plans. Memories gives moments such as “That evening in Lagos” a title, a date, a photo or short video, and an optional caption so either partner can find them again.

The first version puts an **Our Memories** card on Home, using the latest memory’s photo as a cover with a dark fade behind the title. For a video, the cover shows a video icon and the title. Tapping the card opens a timeline ordered by the date each memory happened, where users can add a memory or play a clip. Either partner can add a memory and view the shared timeline. The author can edit or delete their entry. The **Up next** card in the reference can follow as a Home enhancement powered by the existing calendar.

## Adding a photo or video

From **Memories → Add a memory**, choose one of three actions.

- **Choose from device** opens the system picker. On mobile it may offer the photo library or Files, and on desktop it opens the local file chooser. The browser gives Just Us access to the file the user selects.
- **Take photo** opens the device camera on supported mobile browsers using a file input that accepts images and requests camera capture.
- **Record video** requests video capture the same way. On desktop, offer an in-app webcam preview when the browser supports `getUserMedia()` and the user grants permission. A live camera stream supplies the frames for a still photo or for `MediaRecorder` to turn into a video file. Keep the file picker available if a camera is unavailable or permission is denied. [HTML camera capture](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/capture) · [Camera permissions and streams](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

All three paths hand the form a file. Show a private local preview with a **Change** option, then upload only when the user presses **Save memory**. Stop the camera when the user finishes or leaves the form. Start with one photo or short clip per memory. Set a video size and duration limit and test playback across target browsers before settling on accepted formats. Show videos with playback controls and use a thumbnail or a video placeholder on Home.

## How it works

1. **Model the memory.** A Supabase `memories` row holds the title, optional caption, date it happened, media object path and type, conversation ID, author ID, and creation timestamp. The conversation and author IDs are foreign keys, which link a memory to existing records. Use a SQL `date` for the day it happened, since a date like December 14 should stay December 14 when someone travels. Sort by that date and use the creation timestamp and ID to break ties consistently.
2. **Protect the memory and its media.** Use row-level security (RLS) to check access in the database. Both partners can read memories linked to their conversation. Insert policies verify the signed-in author and conversation membership, and edit and delete policies check both membership and authorship. Apply equivalent checks in the private storage bucket. Use short-lived signed URLs to display media after those checks. Keep the storage paths in the row so the app can request fresh URLs when needed.
3. **Save from the form.** Validate the title, date, file type, size, and video duration. Generate an entry ID, upload the media to a unique path under the conversation and author IDs, then insert the row that references it. Disable repeat submission while a save is pending. A database row and a storage object are written separately, so upload success can be followed by a row-write failure. Check whether the row exists before removing uploads after an ambiguous network error. Keep the form data for a retry. For the first version, edits change the title, caption, or date. On delete, remove the row and retry failed media cleanup separately so a visible entry never points to a file the app already deleted.
4. **Read back and present.** Home fetches the latest entry and signs its available cover URL. The timeline fetches entries in pages and signs the media it needs for the current page. Add loading, empty, and error states and refresh the timeline after a successful edit. The same responsive card uses the shared bottom-right glow on mobile and desktop.

## Why this approach

- **Dedicated table with one private photo or clip per entry.** This gives memories their own date and caption and lets them survive independently of chat. Saving references to chat attachments would make the first version faster to build, but deleting a chat message or its attachment could break a memory. A separate attachment table makes sense when we support multiple items per memory and can define their order.
- **Native mobile capture with a desktop camera option.** The device camera gives mobile users familiar controls. An in-app camera everywhere would give us more control over the interface, but would also require managing permissions, camera streams, and recording formats on every device.
- **Use the existing conversation membership.** The app already knows which two users belong together. A new album membership system would duplicate that relationship and add more permission rules. Restricting edits and deletes to the author gives the two accounts clear ownership while both can contribute to the timeline.
- **Fetch on entry and refresh after changes.** This covers the first version without subscription lifecycle or reconnect logic. A realtime subscription is worth adding if a memory needs to appear immediately while the other partner already has the page open.

## Files and responsibilities

| File | Change |
| --- | --- |
| `supabase/migrations/012_memories.sql` | Create the table, timeline index, private media bucket, and database and storage policies. |
| `lib/memories.ts` | Define the memory type and handle queries, signed URLs, and file and row operations so both screens use the same rules. |
| `app/(main)/memories/page.tsx` | Render the timeline, add and edit form, delete confirmation, and loading and error states. |
| `components/MemoryMediaPicker.tsx` | Open the file picker or camera, handle camera permission and cleanup, and hand the selected or captured file to the form. |
| `components/MemoryCard.tsx` | Render the reusable cover, title, date, and accessible navigation. |
| `app/(main)/home/page.tsx` | Load and display the latest memory and link to the timeline. |

If we add **Up next** in a follow-up, Home can read the next event from `calendar_events`. Extract the date and time comparison into a shared Calendar helper so both screens agree about which events are upcoming.

## Verification

Use both partner accounts to create and view memories across devices, and confirm only the author can edit or delete their own entries. Verify that a signed-out or unrelated account cannot read rows or fetch private media. Test choosing a local file, taking a photo, recording and playing a short clip, denying permission, canceling the picker, and closing a camera preview. Check on iOS, Android, and desktop, including the installed mobile app. Test an empty timeline, a failed upload, a retry after an interrupted save, and an expired media URL. Check date order and the Home card on narrow and wide screens.

## Next release proposed for Calendar milestones

A milestone is something that happened, such as the day you met. Its story belongs in one Memory with the actual date it happened. The Calendar can show that same Memory on its date. Make **Show on Calendar** an option on each memory so dates you want to mark can appear alongside plans.

1. **Allow text-only Memories.** Add migration `013_memory_milestones.sql` to allow both media fields to be empty together and add a `show_on_calendar` flag that defaults to off. Existing photos and videos keep their current fields. Update `lib/memories.ts` and the add/edit form in `app/(main)/memories/page.tsx` so a title and date are enough to save. A text-only entry writes a database row and skips the file upload. Update `components/MemoryCard.tsx` so these entries render as deliberate text cards. Both partners can read the entry and the author can edit it, using the existing access rules.
2. **Show selected Memories on Calendar.** In `app/(main)/calendar/page.tsx`, fetch opted-in Memories for the dates displayed in the grid and use their `happened_on` values for day markers. Give the selected day’s entries a **Memory** label and link each one to `app/(main)/memories/[id]/page.tsx`, which loads the individual entry by its ID. The Calendar needs only the ID, title, and date for these entries, so opening it does not download their media. Both views read the same row, which is why changing the title, date, or visibility in Memories changes the Calendar display without a second edit.
3. **Review old anniversaries before converting them.** `supabase/migrations/009_insert_anniversaries.sql` seeded repeated July 23 and November 7 events from 2024 to 2030. Those rows establish that the dates repeat and give us titles to review. They do not establish the original year each event happened. Confirm both original dates, then create one text-only Memory for each confirmed milestone. Leave the existing Calendar events in place until the matching Memory and any desired annual reminders have been verified. During conversion, display a matched original-day entry once and preserve any edits made to the old plan. Use explicit event IDs for conversion so similarly named personal plans are unaffected.
4. **Enable yearly Calendar reminders.** Migration `014_memory_annual_reminders.sql` adds the `repeat_yearly` option to the original Memory. `lib/memoryAnniversaries.ts` calculates the dates for the visible month and avoids duplicating the original date. February 29 anniversaries appear in leap years. A later occurrence is labeled **Anniversary** and opens the original Memory. Existing pre-generated rows can be removed after the couple verifies which Memories should replace them.

Copying milestones into both tables would be quicker initially, but later edits could leave Home, Memories, and Calendar showing different dates or titles. Using the Memory as the single source of truth avoids that synchronization problem. Keeping the current annual events until a recurrence rule is ready also avoids removing reminders during the transition.
