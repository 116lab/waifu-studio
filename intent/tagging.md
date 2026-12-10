# Image tagging
format: 1
subject: apps/api/src/waifu_api/tagger.py
subject: apps/api/src/waifu_api/app.py
subject: apps/api/src/waifu_api/tag_analysis_routes.py
subject: apps/api/src/waifu_api/dependencies.py
subject: apps/api/tests/test_tagger.py
subject: apps/api/tests/fakes/onnx_models.py
subject: apps/web/src/components/tools/ReverseTagsDrawer.tsx
subject: apps/web/src/components/ReverseTagsDrawer.test.tsx
subject: apps/web/src/components/tools/reverseTags.ts
subject: apps/web/e2e/reverse-tags.spec.ts

## Commitments
- Asked what WD14 is for, the owner answered 「WD14是為了品質驗證與標籤反推」. On validation the owner answered 「理論上都要，而且這也是使用者準備提示詞用的，wd14應該是可以任意上傳的工具」. Reverse tags is therefore a tool that takes any image the user chooses or drops, not only one the studio generated, and the tagger engine is a module of its own, `tagger.py`, which takes image bytes and returns tags, so the later validation of generated images can call it without the route or the tool.
  - pytest: `apps/api/tests/test_tagger.py::test_analysis_loads_once_and_feeds_the_declared_size`
  - pytest: `apps/api/tests/test_tagger.py::test_analyze_answers_tags_ratings_and_model`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > uploads a chosen image as base64, shows its preview and Analyzing… until the tags arrive`
- Asked what the user does with the reverse-lookup result, the owner answered 「只是看 複製」; on 2026-12-11 the owner accepted the coordinator's recommendation for A4 of the UI walkthrough, 「照建議」, that the tool also adds the tags to the Create form. The tool shows the tags and ratings, copies them, and adds them to the form's Prompt or Negative prompt (see the Add to Prompt item); it still sends nothing to a tag group or a character card, and shows no threshold control.
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > Copy tags copies the shown tags as one prompt, and each tag copies alone`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > lists character tags, then general tags, in the api's score order with percentages, then the four ratings`
- The owner approved a plan in which the api gains onnxruntime on the CPU to run WD14, the user registers the WD14 model in `local/` as a new model kind, `tagger`, because the project recommends and ships no model, while the project only documents the file format, and this file records the decisions. onnxruntime is the api's one new runtime dependency, with numpy and the packages it brings. Tests use a fake session behind the `TaggerSession` interface, and tiny models written in the ONNX protobuf wire format by a test helper for the real adapter, with no ONNX authoring package.
  - pytest: `apps/api/tests/test_tagger.py::test_the_real_adapter_reads_the_model_and_runs_it_by_its_names`
  - pytest: `apps/api/tests/test_tagger.py::test_the_real_adapter_tags_an_image_end_to_end`
  - pytest: `tests/test_models_lock.py::test_tagger_model_names_a_tags_csv_row_of_the_same_lock`
  - pytest: `tests/test_models_lock.py::test_readme_documents_the_tagger_format_and_a_row_template_that_loads`
- WD14 runs in the api on the CPU, not in ComfyUI, so tagging never competes with generation for the GPU. The coordinator recommended this and the owner answered 「照建議」. The session uses only the CPU execution provider.
  - pytest: `apps/api/tests/test_tagger.py::test_the_real_session_limits_its_threads`
- The tagger is loaded on first use from the one tagger pair of the lock the api read at startup. Each file is read once, checked against its lock size and sha256, and the session and the tags are made from those same bytes, so a file replaced after the check is never loaded. One session is kept. Each analysis compares the files' size, modification and change times and inode with those it loaded, and reads and checks them again when they differ; the old session is let go before the new one loads, so two are never held, and a failed load keeps nothing, so a file put in place or fixed later works without a restart, while a lock change needs an api restart like every other model change.
  This is a coordinator call, not an owner decision.
  The lock is a startup snapshot throughout the api, while the files are what a user downloads or replaces while the api runs; checking stat values on each request is cheap, and reading again only on a change keeps a large model from being read on every analysis.
  - pytest: `apps/api/tests/test_tagger.py::test_analysis_loads_once_and_feeds_the_declared_size`
  - pytest: `apps/api/tests/test_tagger.py::test_changed_files_are_checked_and_loaded_again`
  - pytest: `apps/api/tests/test_tagger.py::test_missing_or_mismatched_files_make_the_tagger_unavailable`
  - pytest: `apps/api/tests/test_tagger.py::test_the_session_is_made_from_the_bytes_that_were_checked`
  - pytest: `apps/api/tests/test_tagger.py::test_a_reload_lets_the_old_session_go_even_when_it_fails`
- onnxruntime runs with 2 intra-op threads, 1 inter-op thread and sequential execution. One analysis runs at a time and none waits: the route takes the `Request` itself, refuses a body that is not `application/json` (a charset parameter allowed) with the 422 `validation_error` FastAPI gives a typed body such as `/jobs`, and only then reserves the tagger on the event loop without blocking, before it reads the body. A request that finds the tagger in use, loading or analyzing, is answered at once with 429 `tagger_busy`, with its body unread and without taking a worker thread. Only the reserved request reads its body, refused with 413 past the source upload's size (its declared length first, then as it streams), parses it with the same validation errors as before, and runs its analysis in the threadpool. The reservation is released however that ends, a refused or cut-off body included, and a client that leaves mid-body is logged as one warning line, without a traceback, and is held until the analysis thread ends even when the client goes away, since that thread still uses the model. The request schema stays in the OpenAPI document, so the client's generated types are unchanged. Memory therefore holds one body and one decoded analysis at most, besides what the gateway holds.
  This is a coordinator call, not an owner decision.
  Two threads leave the api's other requests a core on a small machine. Requests that waited on a lock each held one of the threadpool's 40 shared workers and their decoded upload, so a few dozen slowed every other route; and a body parsed before the reservation still cost every busy request its whole upload, about 480 MiB for 45 of the largest. Refusing before reading keeps both free, and the tool asks the user to try again. Releasing the reservation while a cancelled analysis still ran would let a second one load beside it. A page on another site can send `text/plain` or a form without a preflight, so the media type is held to the same rule as every other typed body, and a client that goes away is ordinary, not an error worth a traceback.
  - pytest: `apps/api/tests/test_tagger.py::test_the_real_session_limits_its_threads`
  - pytest: `apps/api/tests/test_tagger.py::test_a_second_analysis_is_refused_at_once_while_one_runs`
  - pytest: `apps/api/tests/test_tagger.py::test_busy_requests_are_answered_at_once_and_other_routes_stay_fast`
  - pytest: `apps/api/tests/test_tagger.py::test_a_busy_answer_does_not_read_the_body`
  - pytest: `apps/api/tests/test_tagger.py::test_a_failed_read_or_parse_releases_the_reservation`
  - pytest: `apps/api/tests/test_tagger.py::test_a_body_that_is_not_json_is_refused_before_the_tagger_is_reserved`
  - pytest: `apps/api/tests/test_tagger.py::test_json_with_a_charset_is_accepted`
  - pytest: `apps/api/tests/test_tagger.py::test_a_client_that_leaves_mid_body_is_logged_in_one_line`
  - pytest: `apps/api/tests/test_tagger.py::test_a_declared_length_past_the_limit_is_refused_unread`
  - pytest: `apps/api/tests/test_tagger.py::test_validation_errors_are_located_in_the_body`
  - pytest: `apps/api/tests/test_tagger.py::test_a_cancelled_request_keeps_the_tagger_until_its_analysis_ends`
  - pytest: `apps/api/tests/test_tagger.py::test_upload_limits_and_errors_match_source_images`
  - pytest: `tests/test_web_contract.py::test_committed_openapi_matches_the_api`
- Preprocessing gives the result of WD14's own order, without its large square: alpha composited on white, padded to a white square of the long side with the image centred as `(side - width) // 2` places it, resized to the model's input size with bicubic resampling, with EXIF orientation applied, as BGR float32 values 0–255 with a batch axis. A JPEG is decoded at a reduced scale, never below twice the input size, and any image is reduced by a whole factor to no less than twice the input size, then oriented and flattened; the padding is placed at that scale on a white canvas that ends where the square ends, and one bicubic resize maps exactly the square's region, fractional edges included, onto the input, so the content keeps its sub-pixel place. No step works on more than four times the input size. Over the whole square, on a 1 px checkerboard and on smooth images, opaque and translucent, the result differs from padding first by a mean under half a level and at most 16 levels. A 16-bit grey image is scaled to 8 bits. A model whose input is not a fixed square with three channels is unavailable; no size is assumed.
  This is a coordinator call, not an owner decision.
  The WD14 taggers are trained on this geometry. Padding first made a 104-byte 8192×1 PNG allocate an 8192² canvas and a 24-megapixel image add about 660 MB, while resizing the reduced image to the target before padding moved fine textures by up to a pixel, 24 levels and more, because the padding was rounded at the target scale. Reducing only to twice the size leaves the bicubic resize to smooth what the whole-factor reduction aliases. A 16-bit grey image converted directly comes out near white. The browser shows an image with its EXIF orientation applied, so the tags describe the image the user sees, and a size read from the model fits any WD14 variant.
  - pytest: `apps/api/tests/test_tagger.py::test_alpha_is_composited_on_white`
  - pytest: `apps/api/tests/test_tagger.py::test_wide_and_tall_images_are_padded_to_a_centred_white_square`
  - pytest: `apps/api/tests/test_tagger.py::test_channels_are_in_bgr_order`
  - pytest: `apps/api/tests/test_tagger.py::test_the_square_is_resized_to_the_size_the_model_declares`
  - pytest: `apps/api/tests/test_tagger.py::test_shrinking_first_matches_padding_first`
  - pytest: `apps/api/tests/test_tagger.py::test_no_step_works_on_more_than_four_times_the_target_side`
  - pytest: `apps/api/tests/test_tagger.py::test_the_resize_is_bicubic`
  - pytest: `apps/api/tests/test_tagger.py::test_exif_orientation_is_applied_before_padding`
  - pytest: `apps/api/tests/test_tagger.py::test_sixteen_bit_grey_is_scaled_to_eight_bits`
  - pytest: `apps/api/tests/test_tagger.py::test_a_jpeg_is_never_drafted_below_the_input_size`
  - pytest: `apps/api/tests/test_tagger.py::test_input_size_is_read_from_the_model_input_shape`
  - pytest: `apps/api/tests/test_tagger.py::test_input_shapes_other_than_square_nhwc_are_refused`
- A model must have one input, a float32 tensor of rank 4 whose batch is dynamic or 1, and one output, a float32 tensor of rank 2; any other model, such as one with no input at all, is unavailable with a message naming the reason, read inside the loader's error handling. The input and output are run by the names the model declares. An error from onnxruntime while it runs is logged and answered as unavailable with a fixed message that names no file or path.
  This is a coordinator call, not an owner decision.
  The tagger feeds one float32 image and reads one row of scores per image, which it casts and flattens, so any other model could only fail on every request with an internal error; onnxruntime's own message can hold paths.
  - pytest: `apps/api/tests/test_tagger.py::test_models_the_tagger_cannot_feed_are_unavailable`
  - pytest: `apps/api/tests/test_tagger.py::test_a_failing_run_is_unavailable_without_details`
  - pytest: `apps/api/tests/test_tagger.py::test_a_model_whose_signature_cannot_be_read_is_unavailable`
  - pytest: `apps/api/tests/test_tagger.py::test_the_real_adapter_reads_the_model_and_runs_it_by_its_names`
- The tags CSV is read in the `selected_tags.csv` layout, header `tag_id,name,category,count` and one row per model output; category 0 is general, 4 character and 9 rating, other categories are ignored, a blank name is refused, and the ratings must be exactly general, sensitive, questionable and explicit. A score count that differs from the CSV's rows makes the tagger unavailable.
  This is a coordinator call, not an owner decision.
  A CSV that does not match the model would put wrong or empty names on scores, so it is refused instead.
  - pytest: `apps/api/tests/test_tagger.py::test_tags_csv_is_read_in_row_order_with_categories`
  - pytest: `apps/api/tests/test_tagger.py::test_malformed_tags_csv_is_refused`
  - pytest: `apps/api/tests/test_tagger.py::test_a_score_count_that_does_not_match_the_csv_is_refused`
- General tags at or above 0.35 and character tags at or above 0.85 are reported, compared in the model's float32, each with its score and sorted by score and then by name, with all four rating scores. The thresholds are constants of the engine.
  This is a coordinator call, not an owner decision.
  These are WD14's usual defaults; the owner chose view and copy only, so no control exposes them, and comparing in float32 keeps a score of exactly a threshold.
  - pytest: `apps/api/tests/test_tagger.py::test_thresholds_keep_scores_at_or_above_them_sorted_by_score`
  - pytest: `apps/api/tests/test_tagger.py::test_equal_scores_are_ordered_by_tag`
- `POST /tags/analyze` takes `{source: {kind: "upload", data}}`, the JSON shape of a source upload, under the same limits and errors as a source image: 413 `source_image_too_large`, 415 `source_image_unsupported_type` and 422 `source_image_invalid`, including a body that cannot be decoded. It answers `{general, character, rating, model}`, where `model` is the tagger's lock file name. The image is handled in memory and nothing is stored.
  This is a coordinator call, not an owner decision.
  The api has no multipart parser and adds no dependency for one; reusing the source upload keeps one set of image limits and one set of error messages for the web.
  - pytest: `apps/api/tests/test_tagger.py::test_analyze_answers_tags_ratings_and_model`
  - pytest: `apps/api/tests/test_tagger.py::test_upload_limits_and_errors_match_source_images`
  - pytest: `apps/api/tests/test_tagger.py::test_analyze_stores_nothing`
- Without a usable tagger, because none is locked or its files are missing, do not match the lock or cannot be loaded or run, the route answers 503 `tagger_unavailable` with the reason as its detail; before startup it answers the same code with “tagger is not ready”. When the models folder itself is missing, as on the Swarm stack, which mounts none into the api, it answers 503 `tagger_folder_unavailable` with “the models folder is not available to the api”, whether or not a tagger is locked.
  This is a coordinator call, not an owner decision.
  503 is what the api answers for other parts that are not ready, such as presets and the job service; the reason names the user's own file, which helps them fix it, while a missing folder is fixed by mounting it, not by adding a tagger. The folder is checked first, before the lock, since without it no tagger in the lock could load.
  - pytest: `apps/api/tests/test_tagger.py::test_unavailable_tagger_answers_503_with_its_code`
  - pytest: `apps/api/tests/test_tagger.py::test_no_locked_tagger_answers_503`
  - pytest: `apps/api/tests/test_tagger.py::test_no_locked_tagger_and_unloadable_models_are_unavailable`
  - pytest: `apps/api/tests/test_tagger.py::test_a_missing_models_folder_is_named_apart_from_a_missing_tagger`
  - pytest: `apps/api/tests/test_tagger.py::test_a_missing_models_folder_answers_its_own_code`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
- Reverse tags opens as a right-side drawer from a “Reverse tags” / 「反推標籤」 button in the top bar, beside Models and System, and from the More menu below 48em.
  This is a coordinator call, not an owner decision.
  Models and System are the top bar's tools and open the same kind of drawer, which leaves the create form and the gallery where they were and gives a preview and long tag lists room.
  - vitest: `apps/web/src/components/TopBar.test.tsx > Top bar > Reverse tags opens its drawer from the bar, and from the More menu below 48em`
- The drawer takes a PNG, JPEG or WebP image of at most 8 MiB from Choose image or by drop, refuses others before any request, shows its preview and “Analyzing…” / 「分析中…」 in a polite status, and when the tags arrive says “Found N tags” / 「找到 N 個標籤」 there. Choosing another image cancels the earlier request, and only the image chosen last shows its answer or error; each preview is let go when it is replaced. Cancelling frees the api only while the body is still uploading: an analysis already running finishes on the server and keeps the tagger until it ends. So when the image chosen last is answered busy, by `tagger_busy` or by any 429 such as the gateway's own refusal, the drawer sends it again every second, at most 15 times, saying “The tagger is busy with another image; retrying…” / 「標籤模型正在分析另一張圖片，正在自動重試…」 in the status; choosing another image or closing the drawer stops the retries, and when they run out it shows the busy message. Closing the drawer, which the layout keeps mounted, cancels the analysis under way, lets the preview go and clears the result, so the drawer opens empty; unmounting it cancels and lets go as well. It lists character tags, then general tags, each in the api's score order with its score as a whole percentage, and the four ratings. A tagger it cannot use shows “No tagger model” and points to the README section “Reverse tags (WD14 tagger)” by name, with the api's reason; a missing models folder shows “Models folder not available”, says the folder must be mounted into the api and that the Swarm stack does not mount it; a tagger still busy after the retries shows “Another image is being analyzed. Try again in a moment.”; other errors show as the API error codes item of the web intent states, with “Unable to analyze the image.” as the fallback.
  This is a coordinator call, not an owner decision.
  The README is where a user adds a model, and the app links no document elsewhere. The results render outside the status, so without the count a screen reader would hear nothing when the analysis ends; a request no longer wanted is cancelled so its upload stops, but an analysis that has begun cannot be stopped, so the next image would meet a busy tagger for a few seconds; retrying for it, with a bound, spares the user from trying again by hand, and retrying only the image chosen last keeps an abandoned one from taking the tagger again. A result kept after its preview is let go would show tags without their image, and a lookup is quick to repeat, so closing starts the tool afresh.
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > uploads a chosen image as base64, shows its preview and Analyzing… until the tags arrive`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > lists character tags, then general tags, in the api's score order with percentages, then the four ratings`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > says when no tag reached a threshold and disables Copy tags`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > explains that a tagger model must be added in local/ when the api has none`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > tells a missing models folder apart from a missing tagger`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > while the tagger is busy it retries the image every second until it is analyzed`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > gives up after 15 retries and says to try again, in both languages`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > a gateway 429 without a code that is never retried shows the busy message, not a failure`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > stops retrying when another image is chosen`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > stops retrying when the drawer closes`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > refuses other file types and large files before any request, and shows api and network errors`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > analyzes a dropped image`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > shows only the result of the image chosen last, cancelling the earlier request and hiding its error`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > does not show an error for an earlier image that arrives after the later result`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > lets each preview go when it is replaced and when the drawer goes`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > closing the drawer cancels the analysis, lets the preview go and opens empty again`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > closing the drawer after a result clears it, and the next image is analyzed afresh`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > unmounting the drawer cancels the analysis and lets the preview go`
- Copy tags copies the character tags and then the general tags, each in score order as shown, joined by “, ”; each tag's own button copies that tag alone. Underscores become spaces, as this app's prompts write tags such as `long hair`, except in WD14's kaomoji tags such as `^_^`, which keep them, and parentheses are copied escaped, as `\(` and `\)`, so `saber_(fate)` is copied as `saber \(fate\)`. The drawer shows each tag without the escapes, and its button and status name it the same way. Copying uses the clipboard as the image viewer does, says “Copied the tags” or “Copied {tag}” in the status, and says when the clipboard is blocked.
  This is a coordinator call, not an owner decision.
  The tool is for preparing prompts, and ComfyUI reads bare parentheses as weighting, so a copied tag must survive the paste: unescaped, `saber (fate)` would weight `fate` by 1.1 instead of naming the character.
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > Copy tags copies the shown tags as one prompt, and each tag copies alone`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > writes tags as this app's prompts do: spaces for underscores, kaomoji kept, parentheses escaped when copied`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > says when the clipboard is blocked`
- Beside Copy tags the result offers “Add to Prompt” / 「加到提示詞」 and “Add to Negative” / 「加到負面提示詞」, which send every shown tag, the character tags and then the general tags in score order and spelled as Copy tags copies them, to the create form through the Add tags request of `CreateRequestsContext`. The form appends them to Prompt or to Negative prompt after what is there, separated by “, ”, skipping a tag the field already holds whatever its case, and opens the Negative block when it adds to it; ratings are never sent. The request never opens, focuses or closes anything: the drawer stays open with its result, the form stays where it was, shut or open, and shows the tags when it is next seen. The drawer's status says “Added the tags to Prompt” / 「已把標籤加到提示詞」 or “Added the tags to Negative prompt” / 「已把標籤加到負面提示詞」 and nothing more, since the form reports nothing back (see the web intent's item on the form as one-way output). Without a listener for the request the two buttons are not offered, and with no tag found they are disabled, as Copy tags is.
  The owner accepted this on 2026-12-11, 「照建議」, A4 of the UI walkthrough: Reverse tags was a dead end that only reached the clipboard, and the user prepares prompts with it (「使用者準備提示詞用的」).
  Not opening the form is a coordinator call, not an owner decision: the create drawer takes focus when it opens, which would pull the user out of the tool mid-way, and one rule for every width is simpler to learn than a desktop-only auto-open.
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > Add to Prompt and Add to Negative send the shown tags, spelled as they are copied, through the context, say so in the status and keep the drawer open`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > without a listener the Add buttons are not offered, and with no tag found they are disabled`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > a tag list added from Reverse tags is appended to Prompt once without duplicates, a second list appends to Negative prompt and opens its block, and each request is consumed`
  - vitest: `apps/web/src/components/CreateSheet.test.tsx > Create panel > an Add tags request fills the prompt without opening the drawer below 64em or the panel from it`
  - vitest: `apps/web/src/App.test.tsx > App > Add to Prompt in the Reverse tags drawer appends the tags to the form's Prompt through the context, and the drawer stays open`
- The drawer's strings come from the en and zh-Hant catalogs, in Taiwan usage with the catalog's terms (內容分級, 複製, 關閉, api 服務); the questionable rating reads 「尺度較大」, and tags, the model file name, WD14, README and the section's English name stay as written.
  This is a coordinator call, not an owner decision.
  The catalog's existing words keep the tool consistent with the screens the user already knows; 「可疑」 would read as suspicious rather than as a borderline rating; and the README section is found by its English heading, so the message keeps it.
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > is translated into Traditional Chinese while tags and the model name stay as written`
- When an analysis fails after the image was sent, whether by an api error, by the network or by a tagger that stayed busy through every retry, the drawer's alert holds the message, with a “Retry” / 「重試」 button beside it that sends the same image again, the error staying on the page with the button busy and still focused while it does, and the status saying “Analyzing…”; an image refused before any request, for its type or size, has no Retry, because sending it again would be refused again. The api's “tagger not available” answers keep their own notice.
  This is a coordinator call, not an owner decision.
  The user had to choose the same file again by hand after a failure that a second try often clears, as a network blip or a tagger that was busy a moment too long.
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > offers Retry for an analysis that failed after it was sent, and sends the same image again`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > keeps focus on Retry while it sends the image again, ignores a second press, and keeps it when it fails again`
  - vitest: `apps/web/src/components/ReverseTagsDrawer.test.tsx > Reverse tags > offers no Retry for an image that was refused before it was sent`

## Unobserved
- No real WD14 model has been run by the suite: the real adapter runs tiny hand-written models, and the rest of the engine runs a fake session. Whether a given user's model gives sensible tags, and how long an analysis takes on the CPU, are not observed. Direction: misses.
  This is a coordinator call, not an owner decision.
  The project ships no model, and a real tagger is hundreds of megabytes.
  - pytest: `apps/api/tests/test_tagger.py::test_the_real_adapter_tags_an_image_end_to_end`
  - pytest: `apps/api/tests/test_tagger.py::test_analysis_loads_once_and_feeds_the_declared_size`
- On Swarm the api gets `WAIFU_MODELS_DIR=/models` but no models mount, because its data node need not hold the models folder, so the tool says the models folder is not available there. Direction: other: deliberate limit.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_compose.py::test_api_reads_the_models_folder_read_only_for_the_tagger`
  - pytest: `apps/api/tests/test_tagger.py::test_a_missing_models_folder_answers_its_own_code`
  - pytest: `tests/test_models_lock.py::test_readme_says_the_tool_needs_the_models_folder_mounted_and_swarm_has_none`

## Rejected
- Running WD14 in ComfyUI or on the GPU: tagging would compete with generation for the GPU.
- A threshold control, or sending tags to a tag group or a character card: the owner chose view and copy only. Sending them to the create form was rejected with these until 2026-12-11, when the owner accepted adding them to Prompt and Negative prompt (A4, 「照建議」).
- A multipart upload: the api has no multipart parser, and the JSON source upload already carries the limits and errors.
- Waiting for the tagger: a waiting request held a worker thread and its upload, and enough of them slowed every other route.
