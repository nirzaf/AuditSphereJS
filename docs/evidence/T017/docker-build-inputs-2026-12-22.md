# Linux compatibility image: copied root configuration inputs

The compatibility image build and smoke compare a source fingerprint. The
Docker recipe copies the repository's `.npmrc` and the root `tsconfig*.json`
set. On baseline `644997f196d4f266c1bcd9926b918bc32e4cf2c5`, changes to
the install config and an additional root TypeScript config did not change
the fingerprint. That comparison did not establish that those inputs matched.

The regression uses the real fingerprint helper on separate synthetic source
trees. On the prior helper, two assertions failed while the existing ignored
file behavior passed. With the updated inputs, all three cases pass:

- Changing the required install config changes the result, and its absence
  fails the read instead of silently using the old evidence.
- Editing or adding a copied root TypeScript config changes the result;
  removing the added config restores the previous result for that source.
- An ignored local environment file and ordinary generated/build outputs do
  not change the result; committed TypedSQL generated input remains covered.

This is a correction to the local image/source comparison, not a change to
Docker build inputs, dependency resolutions, image provenance guarantees,
provider readiness, or release authority. Historical image receipts are not
relabelled. ARCH-02 and AC-53 external acceptance stay open.
