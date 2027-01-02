#!/bin/bash
set -eo pipefail
node --version
node evidence/measure-private-details.mjs 5
