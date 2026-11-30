#!/usr/bin/env bash
# Merges a pull request by rebase once its gates have passed.
#
# GitHub's own auto-merge (`gh pr merge --auto`) is not available for this repository, so
# this waits for the checks itself. It never looks at the pull request's code: it only
# reads the status of the named checks on the head commit and then merges.
#
# Env: GH_TOKEN (a PAT: a merge signed by GITHUB_TOKEN triggers no workflow on main),
#      REPO (owner/name), PR (number), SHA (head commit).
set -euo pipefail

required=("all-green" "vulnerable dependencies")
deadline=$((SECONDS + 45 * 60))

conclusion_of() {
  # Latest run of the check with that name on the head commit: "", "pending" or its conclusion.
  gh api "repos/$REPO/commits/$SHA/check-runs?per_page=100" --jq \
    "[.check_runs[] | select(.name == \"$1\")] | sort_by(.started_at) | last
     | if . == null then \"\" elif .status != \"completed\" then \"pending\" else .conclusion end"
}

while :; do
  waiting=0
  for name in "${required[@]}"; do
    result=$(conclusion_of "$name")
    case "$result" in
      success) ;;
      "" | pending) waiting=1 ;;
      *)
        echo "::notice::'$name' ended as '$result'; leaving this pull request to be merged by hand."
        exit 0
        ;;
    esac
  done
  if [ "$waiting" -eq 0 ]; then break; fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::notice::the checks did not finish in time; leaving this pull request to be merged by hand."
    exit 0
  fi
  sleep 20
done

# The head must still be the commit whose checks passed.
head=$(gh api "repos/$REPO/pulls/$PR" --jq .head.sha)
if [ "$head" != "$SHA" ]; then
  echo "::notice::the pull request moved on to $head; a newer run handles it."
  exit 0
fi

if [ "${DRY_RUN:-}" = 1 ]; then
  echo "dry run: would merge #$PR at $SHA"
  exit 0
fi
gh pr merge "$PR" --repo "$REPO" --rebase --match-head-commit "$SHA"
