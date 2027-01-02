<!-- Generated from packages/contracts/src/events.ts by `pnpm --filter @speeedy/contracts generate`. Do not edit by hand. -->

# Speeedy analytics events

Every event Speeedy can send. Each carries a random Visit ID that is held in memory only and changes on reload, and never a person profile, an IP address or any document text. Properties are fixed choices, bounded numbers or yes/no values. The one exception is the free text a reader types into the survey form.

## `$pageview`

A page or screen was opened. Carries the route pattern only: no query, no hash, no title.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `route` | one of `/`, `/reader`, `/library`, `/stats`, `/training`, `/training/course`, `/training/course/[lesson]`, `/training/sprints`, `/training/chunk-width`, `/s`, `/account/[page]`, `/reading-speed-test`, `/pdf-speed-reader`, `/epub-speed-reader`, `/adhd-reading-tool`, `/text-to-speech-reader`, `/spreeder-alternative`, `/learn`, `/learn/[slug]`, `/share-link`, `/support`, `/plus`, `/privacy`, `/privacy/events`, `/terms`, `/changelog`, `/classic`, `other` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `feature_survey_answered`

One answer sheet of the feature survey: a yes or no per idea, what the reader reads, and an optional own idea in free text.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `idea_listen_voices` | yes or no | no |
| `idea_sync` | yes or no | no |
| `idea_browser_button` | yes or no | no |
| `idea_speed_training` | yes or no | no |
| `idea_comprehension_check` | yes or no | no |
| `idea_photo_to_text` | yes or no | no |
| `idea_read_later` | yes or no | no |
| `idea_focus_settings` | yes or no | no |
| `idea_classroom` | yes or no | no |
| `idea_bilingual` | yes or no | no |
| `idea_ai_help` | yes or no | no |
| `own_idea` | free text, up to 500 characters (typed into a survey or feedback form only) | no |
| `reads` | one of `articles`, `books`, `papers`, `documents`, `fiction`, `news`, `other` | no |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `survey_found`

The answer to the one-question survey 'How did you find Speeedy?', asked once after a first minute of reading. One fixed choice.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `answer` | one of `google`, `ai`, `reddit`, `school`, `friend`, `other` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `survey_reading`

The answer to the one-question survey 'What are you mainly reading?', asked once after the third Session. One fixed choice.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `answer` | one of `study`, `work`, `leisure`, `training` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `survey_disappointment`

The answer to the one-question survey 'How would you feel if Speeedy disappeared?', asked once after the fifth Session. One fixed choice.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `answer` | one of `very`, `somewhat`, `not` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `survey_voice_rating`

A rating of the on-device voice, asked once after the reader has listened to it. One fixed choice.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `answer` | one of `good`, `ok`, `bad` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `survey_next`

The answer to the one-question survey 'What should Speeedy add next?', asked once, after the tenth Session or of a Plus subscriber. One fixed choice.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `answer` | one of `ai`, `languages`, `voices`, `other`, `nothing` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `feedback_sent`

A feedback message a reader typed and sent: what it is about, which part of Speeedy, the message itself, and the app version, route and surface it was sent from. No email address, and no document text unless the reader typed it in.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `topic` | one of `bug`, `idea`, `praise`, `other` | yes |
| `area` | one of `reading`, `files`, `listen`, `library`, `other` | yes |
| `message` | free text, up to 2000 characters (typed into a survey or feedback form only) | yes |
| `app_version` | free text, up to 32 characters (typed into a survey or feedback form only) | yes |
| `route` | one of `/`, `/reader`, `/library`, `/stats`, `/training`, `/training/course`, `/training/course/[lesson]`, `/training/sprints`, `/training/chunk-width`, `/s`, `/account/[page]`, `/reading-speed-test`, `/pdf-speed-reader`, `/epub-speed-reader`, `/adhd-reading-tool`, `/text-to-speech-reader`, `/spreeder-alternative`, `/learn`, `/learn/[slug]`, `/share-link`, `/support`, `/plus`, `/privacy`, `/privacy/events`, `/terms`, `/changelog`, `/classic`, `other` | yes |
| `surface` | one of `web`, `pwa`, `twa`, `share-link` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `daily_goal_met`

A reader's reading for the day reached their Daily Goal. Carries the goal and the Streak as buckets only, never exact numbers, a date or any text.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `goal_minutes` | one of `1-5`, `6-10`, `11-20`, `21-30`, `31-60`, `61-plus` | yes |
| `streak_days` | one of `1`, `2-3`, `4-7`, `8-14`, `15-30`, `31-plus` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `lesson_started`

A reader started a Lesson. Only the Lesson number is sent.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `lesson` | whole number from 1 to 7 | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `lesson_finished`

A reader finished a Lesson. Only the Lesson number is sent.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `lesson` | whole number from 1 to 7 | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `check_shown`

The Check yourself button was offered, counted once for each part read. Nothing else is sent.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `check_opened`

A reader opened Check yourself, counted once for each part read. Nothing else is sent.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `check_finished`

A reader showed the text again in Check yourself, counted once for each part read. Carries which way they chose (typing, filling in blanks or just thinking) and nothing about what they wrote, how much, or how it compared.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `way` | one of `type`, `blanks`, `think` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `quiz_finished`

A reader left Quiz me after answering, counted once for each quiz. Carries how much was right as a band (up to 40%, 41 to 79%, 80 to 99% or all) and nothing about the questions, the answers or the text.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `score_band` | one of `0-40`, `41-79`, `80-99`, `100` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `quiz_bad_question`

A reader threw a question out of their Quiz me score. Carries the reason they chose (wrong answer, unclear or not in the text) and nothing about the question or the text.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `reason` | one of `wrong_answer`, `unclear`, `not_in_text` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `listen_start`

A reader started Listen on a text. Carries the text's language as one of a fixed list (`other` for the rest) and which view was on the page at the first Play, the full text or one word (left out by an older open app). Nothing else: no voice, no title, no text.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `document_language` | one of `en`, `es`, `fr`, `de`, `it`, `pt`, `nl`, `sv`, `da`, `no`, `fi`, `pl`, `cs`, `sk`, `sl`, `hr`, `sr`, `ru`, `uk`, `bg`, `tr`, `el`, `hu`, `ro`, `ar`, `he`, `hi`, `ja`, `ko`, `zh`, `other` | yes |
| `view` | one of `fulltext`, `word` | no |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `session_started`

A reading Session started. Carries where the text came from, the surface Speeedy runs on, the launch channel from the first address (only from a fixed list, otherwise `other`, and left out when there was none), whether this is the first month of reading this device has not yet counted, and two buckets the device works out from its own Sessions: days since the first Session and lifetime Sessions. No date, no count, no text.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `source` | one of `own`, `demo`, `share` | yes |
| `surface` | one of `web`, `pwa`, `twa`, `share-link` | yes |
| `ref` | one of `hn`, `x`, `reddit-speedreading`, `reddit-opensource`, `reddit-sideproject`, `reddit-studytips`, `ph`, `alternativeto`, `chrome-store`, `edge-store`, `amo`, `play`, `github`, `newsletter`, `changelog`, `readme`, `twa`, `other` | no |
| `first_this_month` | yes or no | yes |
| `days_since_first` | one of `0`, `1-6`, `7-29`, `30-89`, `90-plus` | yes |
| `lifetime_sessions` | one of `1`, `2-5`, `6-20`, `21-plus` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `theme_editor_opened`

A reader opened the Custom Theme editor, to make a theme or edit one. A count only: no colour, no name and no starting Theme.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `theme_saved`

A Custom Theme was saved. Sent only when the save worked. A count only: no colour, no name and no starting Theme.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `plus_line_shown`

A quiet Plus line was shown after a finished Listen Session or in the Library. Carries only which line was shown, never the text, title or document.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `line` | one of `listen-voices`, `library-sync` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `plus_line_pressed`

A reader pressed the link to Plus on a quiet Plus line. Carries only which line was pressed, never the text, title or document.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `line` | one of `listen-voices`, `library-sync` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `file_uploaded`

A file was opened and read. Carries its format as one of a fixed list (`other` for the rest): no name, no size, no word count, no text.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `format` | one of `txt`, `markdown`, `csv`, `html`, `docx`, `epub`, `odt`, `rtf`, `doc`, `pdf`, `mobi`, `azw3`, `fb2`, `other` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `parse_failed`

A file could not be read. Carries the reason as one of a fixed list: no name, no message, no text.

Sent by: the app. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `reason` | one of `drm`, `scanned-pdf`, `unsupported`, `empty`, `encoding-suspect`, `too-big` | yes |
| `exp_quiz_me` | one of `off`, `on` | no |
| `exp_catch_up` | one of `off`, `on` | no |

## `checkout_started`

The Worker opened a hosted checkout for the Plus plan, which offers annual and monthly. Carries only whether the launch price was offered.

Sent by: the server. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `offer` | one of `launch`, `standard` | yes |

## `newsletter_signup`

A reader asked to join the newsletter and the signup was passed on for confirmation. Carries the topic and the page of the form only, never the address.

Sent by: the server. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `topic` | one of `speeedy`, `speeedy_building` | yes |
| `page` | one of `home`, `stats`, `account`, `support`, `plus`, `about`, `changelog`, `other` | yes |

## `voice_request`

A Server Voice request handled by the Worker. Carries only its outcome enum, never the sentence text, the voice or the Account.

Sent by: the server. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `outcome` | one of `ok`, `warm`, `budget_paused`, `quota_exceeded`, `too_many_in_flight`, `too_many_timeouts`, `account_changed`, `rate_limited`, `timeout`, `upstream_error`, `bad_request` | yes |

## `ai_action`

An AI action (Quiz me, or a Catch me up reminder) handled by the Worker. Carries only which kind it was, which plan the Account is on and its outcome, never the text sent, the answer, the model's output or the Account.

Sent by: the server. Schema version 1.

| Property | Value | Required |
| --- | --- | --- |
| `kind` | one of `quiz`, `reminder` | yes |
| `plan` | one of `free`, `plus` | yes |
| `outcome` | one of `ok`, `disabled`, `bad_request`, `quota_exceeded`, `too_many_in_flight`, `rate_limited`, `budget_paused`, `bad_answer`, `timeout`, `upstream_error`, `cancelled` | yes |

## `$exception`

An error report. It carries an error code and stack frames and nothing else: no error message, no variables, no source lines. A frame is one of the app's own bundle paths, a line, a column and a function name; code from anywhere else is a fixed `external` frame. It does not go through the registry above; it has its own fixed shape, and the server turns it into PostHog's `$exception` with an empty message, the code as the fingerprint and a fixed description per code.

Sent by: the app. Schema version 1. At most 5 per Visit.

| Property | Value | Required |
| --- | --- | --- |
| `code` | one of `unhandled_error`, `unhandled_rejection`, `render_error`, `parser_error`, `storage_error`, `audio_error` | yes |
| `frames` | up to 20 stack frames, each one of the app's own bundle paths (no origin, query or hash) or the fixed marker `external`, a line, a column and a function name that is plain identifiers joined by dots (or `?`) | yes |
