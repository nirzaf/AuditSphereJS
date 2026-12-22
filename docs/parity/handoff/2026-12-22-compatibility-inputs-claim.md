# T017 / ARCH-02: Bind the compatibility smoke to Docker build inputs

Codex, starting from `644997f196d4f266c1bcd9926b918bc32e4cf2c5`. Scope is the local source fingerprint helper, a synthetic fingerprint regression and a separate T017 evidence note. This does not edit Docker recipes, CI, install policy, dependencies, release configuration, UI, or the active offboarding/archive changes.

The Docker recipe consumes checked-in `.npmrc` and root `tsconfig*.json`. Check that their ordinary edits invalidate the Docker source comparison rather than carrying forward a result for different inputs. Check unchanged inputs remain stable and ignored local settings do not become build inputs. Use the existing helper in an isolated synthetic tree, run the repository checks and track the exact hosted image result, without claiming deployment compatibility or release approval.
