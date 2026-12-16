#!/bin/sh
# Build the TEST-ONLY bundle (curated piece + the exercise sheets in poc/fixtures/sheets)
# into poc/dist-fixtures/, then put the production catalog back. The shipped build never
# contains fixtures: they exist only so existing recorded takes can be graded in the browser.
set -eu
cd "$(dirname "$0")/../.."
tools/.venv/bin/python tools/build_catalog.py --with-fixtures
npx vite build --outDir poc/dist-fixtures
tools/.venv/bin/python tools/build_catalog.py
