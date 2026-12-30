# Supplemental notices for the macOS application

The packaging script reads local npm archives unpacked by `npm ci`. These
supplements cover packages that ship no separate license file. Review them
when updating the listed versions. Packaging requires no network access.

- The two math packages use identical root license texts from their npm
  release commits for [remark-math 6.0.0](https://github.com/remarkjs/remark-math/blob/d5d0660b150810a535bbb07eac6cc96a4510aa24/license)
  and [rehype-katex 7.0.1](https://github.com/remarkjs/remark-math/blob/88a9497e1ede93b958237c85edbf5651faeca7af/license).
- [standardwebhooks 1.1.1](https://github.com/standard-webhooks/standard-webhooks/blob/b4d2c14fc5b4ccff3ff271e3b087dff812254c59/libraries/LICENSE)
  uses the MIT license in the libraries directory.
- [format 0.2.2](https://www.npmjs.com/package/format/v/0.2.2) links to
  [the author's MIT terms](https://sjs.mit-license.org/license.txt).
  The attribution comes from the package's own Readme.md because the
  linked template prints the current year.
- [dingbat-to-unicode 1.0.1](https://github.com/mwilliamson/dingbat-to-unicode/blob/b27f259b49907f99b1b9097abba5a9668106b779/js/package.json)
  specifies BSD-2-Clause and Michael Williamson as author. The supplement
  reproduces that attribution and the BSD-2-Clause terms as printed in
  the author's mammoth package. No copyright year is supplied upstream.
- [Next.js 16.5.1](https://github.com/vercel/next.js/blob/v16.5.1/packages/next/package.json)
  records dependency versions for modules bundled in dist/compiled.
  For entries lacking license files, next-compiled.txt reproduces license
  sections from the versioned npm READMEs for constants-browserify,
  data-uri-to-buffer and the two proxy agents, and license files from the
  named releases of punycode, css.escape, setimmediate and @edge-runtime/cookies.
  The unistore README provides the author and MIT license link. The
  supplement includes the MIT terms with this attribution.
