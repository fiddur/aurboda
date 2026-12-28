# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue, discussion or pull request:
**[Report a vulnerability](https://github.com/fiddur/aurboda/security/advisories/new)** (on GitHub:
the repository's **Security** tab, then **Report a vulnerability**). Only the maintainer and the people
invited to the report can read it.

It helps to include:

- what someone could do with it, and what they need first (an account, a link, a server that federates
  with yours),
- the steps to reproduce it,
- the version: what your server shows on its Help page (`/help`), or the app version on Android.

Aurboda is a personal project, so there is no bounty and no promised response time. You will be credited
in the advisory if you want to be.

Please test against a server of your own (the [quick start](README.md#quick-start-docker) runs one), not
against aurboda.net or someone else's: the data on them is people's health data.

## Supported versions

Only the latest release gets fixes: the `fiddur/aurboda:latest` image and the stable Android release.
See [Updating](README.md#updating).

## Running a server

What an exposed server should have set is described in [docs/docker.md](docs/docker.md) and, for sign-in,
in [docs/admin.md](docs/admin.md).
