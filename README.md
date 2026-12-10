# MIREA Study

Agent skill and CLI for MIREA Moodle courses, assignments, deadlines, BRS
points, downloads, and authorized assignment uploads. Not affiliated with MIREA.

## Install

Requires Linux, Fish, Node.js 22+, util-linux (`flock`), and Zenity. Login
requires a graphical desktop session. From this checkout:

```sh
npm ci
npx playwright-core install firefox
./scripts/mirea.fish --help
```

Install or link this directory into your agent's skill-discovery directory.
Keep this checkout as the source of truth; do not maintain a second edited copy.
The agent reads `SKILL.md` and resolves `SKILL_ROOT` from its location.

## Private settings

The CLI loads optional `.env` defaults from this repository's root, regardless
of the working directory. Existing environment variables take precedence,
including explicitly empty values. `.env` is Git-ignored; create it locally
when installing a fresh clone. For example:

```dotenv
MIREA_COURSE_BLACKLIST="/absolute/path/to/course-blacklist.json"
MIREA_PROFILE="/absolute/path/to/private/browser"
```

Use literal paths: `~`, `$HOME`, and shell commands are not expanded.
Do not put login credentials or verification codes in this file.
Missing `.env` is allowed; an unreadable file produces `SETUP_REQUIRED`.

The shipped `course-blacklist.json` is empty. Keep your exclusions outside
this checkout, for example at `${XDG_CONFIG_HOME:-$HOME/.config}/mirea-study/course-blacklist.json`.
Its format is a JSON object mapping decimal course IDs to nonempty names.
Set `MIREA_COURSE_BLACKLIST` to that file's absolute path in your shell or
agent environment. It replaces the shipped default; changes apply on the next
command. A missing or malformed selected file is an error, not an empty list.

Firefox stores authenticated session data outside the checkout at
`~/.local/share/mirea-study/browser`. `MIREA_PROFILE` can select another
private profile directory. Never share that directory or commit it. The launcher
serializes commands through `~/.local/state/mirea-study`.
Credentials and verification codes are entered only through Zenity.
Downloads go to the current directory: run download commands from a private
destination outside this checkout. Do not commit portal output, screenshots,
coursework, grades, browser traces, cookies, or local configuration.

Uploads append files and save changes; saving can itself submit work.
The CLI never clicks a separate final-submit button or accepts an authorship
statement. Use only explicitly authorized files and assignments.
See [the output contract](references/output-schema.md) for details.

## Development and publication

```sh
npm test
```

Tests use synthetic data, local routes, and temporary profiles, not your
Moodle account. Firefox must be installed. GitHub Actions runs the same tests.

Start a fresh Git repository from this directory; do not import private Git
history. Before the first commit, configure a deliberate public author alias
and your GitHub-provided noreply email using repository-local Git settings.
Do not enable signing with an identity you intend to keep private.

Review every file in the first commit and every later diff before pushing.
Use feature branches and pull requests for ongoing changes. Enable GitHub
secret scanning and push protection where available; neither detects all
personal information. `.gitignore` is a convenience, not a privacy boundary.
Publishing under a GitHub account associates the project with that account.

This tree contains no inherited Git history or remote configuration. No
repository initialization, commit, or upload is required to use it locally.

## License

MIT; see [LICENSE](LICENSE). Third-party dependencies retain their own licenses.
