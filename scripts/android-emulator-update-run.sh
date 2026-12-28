#!/usr/bin/env bash
# The second test run of .github/workflows/android-emulator.yml: gives the backend it started a
# newer build of the app to carry, and runs the test that updates the app from it.
#
#   scripts/android-emulator-update-run.sh <directory with aurboda.apk and version.json>
#
# Needs the workflow's environment: BACKEND_PORT, TEST_USER, TEST_PASSWORD and SCREENSHOT_DIR.
set -euo pipefail

update=$(cd "${1:?usage: scripts/android-emulator-update-run.sh <directory>}" && pwd)
version=$(jq -er .versionName "$update/version.json")
status_url="http://127.0.0.1:${BACKEND_PORT}/api/status"

container=$(docker ps -q \
  --filter label=com.docker.compose.project=aurboda-tryout-cloud \
  --filter label=com.docker.compose.service=aurboda)
docker cp "$update/." "$container:/app/apk/"
docker restart -t 30 "$container" > /dev/null

carried() {
  curl -fsS -m 5 "$status_url" | jq -er '.android_app.version_name'
}
for _ in $(seq 1 60); do
  [ "$(carried 2> /dev/null || true)" = "$version" ] && break
  sleep 5
done
if [ "$(carried || true)" != "$version" ]; then
  echo "the backend does not carry $version" >&2
  docker logs --tail 60 "$container" >&2
  exit 1
fi

cd "$(dirname "$0")/../apps/android"
argument=-Pandroid.testInstrumentationRunnerArguments
./gradlew connectedGithubDebugAndroidTest \
  "$argument.class=net.aurboda.UpdateTest" \
  "$argument.updateVersion=$version" \
  "$argument.serverUrl=http://10.0.2.2:$BACKEND_PORT" \
  "$argument.username=$TEST_USER" \
  "$argument.password=$TEST_PASSWORD" \
  "$argument.screenshotDir=$SCREENSHOT_DIR"
