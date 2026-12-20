Tool notes: never read, cat, grep or list any .env or .env.example file. Open files by exact path.

Add a 'watch' target to the Makefile that runs scripts/watch_log.sh (live view of the newest run log), with a help line in the same style as the other targets. Also add a short 'Watching a run' note under the overnight-run section of README.md mentioning make watch. Check that make help lists it. Do not commit.
