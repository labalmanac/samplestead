# Citing samplestead

If samplestead helped work that you publish, please cite it. A citation is how research software gets counted, and it tells readers which version you ran.

## How to cite

The repository has a [CITATION.cff](../CITATION.cff) file. On GitHub, the "Cite this repository" button on the repository page turns it into APA or BibTeX text for you.

Cite the version you used. `samplestead --version` prints it, and the app shows it under its name in the navigation.

```bibtex
@software{samplestead,
  author  = {{The samplestead contributors}},
  title   = {samplestead},
  version = {0.8.0},
  year    = {2026},
  url     = {https://github.com/labalmanac/samplestead}
}
```

There is no DOI yet and no paper to cite. Both are described below, and this page and `CITATION.cff` will change when they exist.

## A DOI through Zenodo (maintainers)

[Zenodo](https://zenodo.org) keeps a copy of each release and gives it a DOI, so a citation still resolves if the repository moves. It has to be switched on by someone who owns the repository. It cannot be done from inside the repository, so it has not been done yet.

1. Make the repository public. Zenodo only archives public repositories.
2. Sign in at zenodo.org with the GitHub account that owns the repository, open the GitHub page in your Zenodo account settings, and flip the switch next to `labalmanac/samplestead`.
3. Publish a release (see [Releases](releases.md)). Zenodo archives releases made after the switch was flipped, not earlier ones.
4. Zenodo reads the title, authors, license and keywords from `CITATION.cff`. Check the record it made, and correct the authors there if needed.
5. Zenodo gives two DOIs: one for that version, and a "concept" DOI that always points at the newest version. Add the concept DOI to `CITATION.cff`:

   ```yaml
   identifiers:
     - type: doi
       value: 10.5281/zenodo.NNNNNNN
       description: All versions of samplestead
   ```

   Then add the badge Zenodo offers to the top of the README, and the DOI to the BibTeX entry above.

Before step 3, replace "The samplestead contributors" in `CITATION.cff` with the people who should be named, with ORCID iDs where they have them. A record with named authors is easier to cite and to find.

## A paper in the Journal of Open Source Software

`paper/` holds a draft of a paper for the [Journal of Open Source Software](https://joss.theoj.org) (JOSS): `paper.md` and `paper.bib`. A workflow builds a PDF of it, which you can download from the run's artifacts.

The draft is not ready to submit, and the project is not yet eligible. JOSS screens submissions before review, and at the time of writing samplestead would not pass:

- **Six months of public history.** The repository must have been public for more than six months, with development spread over that time.
- **Evidence of research use.** JOSS asks for use in real research, at minimum by the developers themselves: a publication or preprint, or a documented adoption by a lab. Statements about future use do not count. The draft says plainly that there is none to report yet.
- **Authors.** The draft has placeholders for names, ORCID iDs and affiliations.
- **An AI usage disclosure.** JOSS requires every paper to state whether generative AI tools were used for the software, the documentation or the paper, which tools, for what, and how the output was checked. Only the authors can write this truthfully, so the section in the draft is left for them. Leaving it out, or getting it wrong, is treated by the journal as an ethical breach.

Once a paper is published, its DOI becomes the preferred citation and goes into `CITATION.cff` under `preferred-citation`.
