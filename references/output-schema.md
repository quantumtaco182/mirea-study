# MIREA CLI output

One-shot invocations write one JSON object to stdout. Success is
`{"ok":true,"data":{...}}` (exit 0); failure is
`{"ok":false,"error":{"code":"...","message":"..."}}` (exit 1, or 2 for
`AUTH_REQUIRED` and `MFA_REQUIRED`). Two-factor input uses a masked Zenity
dialog, not terminal output.
No raw browser diagnostics or authentication data are included.
Errors include `error.diagnostics.stage`, identifying the command or its
enrolled-course/grade-report step. Unexpected errors additionally include
`category` (`TIMEOUT`, `INVALID_RESPONSE`, or `UNEXPECTED_ERROR`).
Known error codes are not repeated as categories. Diagnostics contain only
fixed labels, never raw exception messages, URLs, HTML, or credentials.

| Command | `data` on success |
|---|---|
| `courses` | `{courses: [{id, name, url}]}` |
| `course <id>` | `{id, name, url, activities: [{id, name, type, url, downloadId?}], materials: [Material]}` |
| `assignments [--course <id>]` | `{courses: [CourseAssignments], unavailableCourses: [{id, name}]}` |
| `assignment <id>` | `{id, name, url, courseId, courseName, description, due, dates, submissionStatus, gradingStatus, grade, submissionFields, feedbackFields, materials}` |
| `deadlines` | `{courses: [CourseAssignments], unavailableCourses: [{id, name}]}`; only tasks with index due dates |
| `grades` | `{grades: [{courseId, courseName, url, brs}], unavailableCourses: [{id, name}]}`; current published BRS points from each course's user grade report |
| `download <id>` | `{id, filename, path, bytes}`; writes into the current directory and never overwrites |
| `upload [--dry-run] <id> <file>...` | `{id, url, dryRun, files: [{filename, path, bytes}], submissionStatus}` |
| `status`, `login` | `{authenticated: true}`; otherwise a structured error |
| `interactive` | JSON Lines: the normal response envelope for each entered command, using one browser/page |

After a successful login, subsequent commands reuse the Moodle session.
Moodle's own session timeout still applies.

`interactive` holds the same per-user lock for its whole lifetime and runs
commands sequentially. Use normal command syntax, one line at a time; blank
lines are ignored, and shell syntax/quoting is not supported. `--help` works
inside the session; nested `interactive` is rejected. Downloads use the
directory from which the launcher was started.
TTY prompts and instructions go to stderr; stdout contains JSON only.
Each command failure is reported without ending the session or retrying it.
`exit`, `quit`, or EOF close Firefox and release the lock, with no extra JSON
response; EOF drains already queued commands. Clean session exit is 0 even
after command errors, so consumers must check every response's `ok`.
Ctrl+C/SIGINT, SIGTERM, and SIGHUP request exit after the current command
finishes (cancel an open Zenity dialog if necessary); exit codes are 130,
143, and 129 respectively. Interactive mode owns these signals so Playwright
does not close the browser before session persistence and cleanup.
Browser startup failures use the usual error envelope and exit status.
If stdout closes, the session cleans up and exits 1 with a safe stderr message.

`MIREA_COURSE_BLACKLIST` selects an external JSON file mapping excluded
course IDs to human-readable names. Use an absolute path, outside the
checkout. Without it, the empty `course-blacklist.json` at the skill root
is used. Matching uses IDs, not name substrings, so renames do not bypass
the filter and similarly named academic courses remain visible.
Excluded courses are absent from `courses`, `assignments`, `deadlines`,
`grades`, and `unavailableCourses`; they are not coverage errors.
Explicit `course <id>`, `assignments --course <id>`, and assignment details
belonging to an excluded course return `NOT_AVAILABLE` without course data.
Edit the JSON mapping to add/remove exclusions; changes apply on the next
command, independent of the working directory. An invalid or unreadable
configuration returns `SETUP_REQUIRED`. This is an output filter, not an
enrollment change or access-control mechanism.

`grades[].brs` is `{points}` from the grade item **Сумма баллов**.
`points` is a number; a dash/unpublished score gives `points: null`, never zero.
If the course has no such item, `brs` is `null`; inaccessible reports also
produce `brs: null` and an entry in `unavailableCourses`.
No course-total or assignment-score fallback is used. BRS may live in a
separate course from its teaching materials; keep IDs and report URLs distinct.
The former overview `grade` field is replaced by `brs`.

`CourseAssignments` is `{id, name, assignments: [AssignmentRow]}`.
Course identity appears once per group. Groups retain course/task order;
courses without tasks are omitted, except an explicitly requested empty
course in `assignments --course <id>`. `deadlines` omits empty groups.
`AssignmentRow` is `{id, name, url, due, submissionStatus, grade}`.
`due` is `{display, timeZone}` or `null`.
`deadlines` includes past and future due dates as displayed by the
assignment indexes; check `assignment <id>` for individual extensions.
The displayed date is localized and is not a machine timestamp.
`timeZone` is Moodle's configured display time zone, or `null` if not
published. `dates`, `submissionFields`, and `feedbackFields` are arrays of
`{label, value}` from the relevant page. Description, statuses, grade,
and course names can be `null` when Moodle does not display them.
`description` contains only the assignment introduction, or `null` when
absent; activity dates and completion requirements are not instructions.
Activity and material names exclude accessibility-only type labels.
An empty list does not imply no assignments in `unavailableCourses`.

Course and activity IDs are decimal strings; an assignment ID is its
course-module ID, not its internal Moodle assignment record ID.
`Material` is `{id, name}` for a direct attachment (`file:…`).
File and Folder modules appear only in `course.activities`, with an exact
`downloadId` (`resource:…` or `folder:…`); they are not duplicated in `materials`.
Pass a returned `downloadId` or material `id` exactly to `download`.
Assignment attachments remain in `assignment.materials`. External URLs are not downloaded.

Downloads prefer the UTF-8 `filename*` header parameter. For legacy
`filename` parameters, valid raw UTF-8 bytes are decoded before sanitizing
and saving the filename; other Latin-1 names are preserved. The returned
`filename` and `path` describe the actual saved file.

Uploads append local nonempty regular files using Moodle's file editor.
Relative paths resolve from the launch directory. Quote paths containing spaces
in a one-shot shell invocation; interactive mode does not support quoting.
Duplicate basenames and existing submission filenames return `FILE_EXISTS`;
no replacement or deletion is performed. Excluded courses cannot be uploaded to.
`--dry-run` checks local files and editor availability/collisions without
uploading or saving; it does not guarantee server file-type/size acceptance.
Normal success requires saved attachment links for every new and existing
file. `submissionStatus` is Moodle's displayed status, or `null` when unknown
(always `null` for dry-run). The CLI never clicks the separate submit button
or accepts a submission statement. **Saving may itself submit work** when
the assignment has no separate submit step. Do not equate upload with draft.
`UPLOAD_FAILED` means upload/save was not confirmed; partial drafts or saved
files may remain. Inspect the assignment before retrying; there is no automatic
retry or rollback. The command does not change online-text submissions.

`AUTH_REQUIRED`: run `login` once, then retry the original command.
`MFA_REQUIRED`: Zenity was cancelled, timed out, could not open, or the
code was invalid or rejected. The dialog accepts exactly six digits and
times out after 120 seconds. Retry `login` only when the user is ready.
Other MFA methods may not be supported.
`CREDENTIALS_UNAVAILABLE`: the Zenity sign-in dialog was cancelled,
timed out, or could not open. `CREDENTIALS_INVALID`: a username or
password was missing. Missing Zenity is `SETUP_REQUIRED`. Other error codes
are `INVALID_ARGUMENT`, `SETUP_REQUIRED`, `BROWSER_UNAVAILABLE`,
`AUTH_FAILED`, `NOT_AVAILABLE`, `PORTAL_ERROR`, `FILE_EXISTS`,
`DOWNLOAD_FAILED`, and `UPLOAD_FAILED`.
