<p align="right">
  <a href="SECURITY.md">简体中文</a> · <strong>English</strong>
</p>

# Security Policy

Do not disclose unpatched security vulnerabilities, credentials, tokens, or
directly exploitable details in public issues, pull requests, discussions, or
chat.

## Reporting a vulnerability

Use the private security reporting channel provided by your deployment administrator.
If you have repository access and private vulnerability reporting is enabled, you can
also use the [AIbert private reporting form](https://github.com/llcccww12/AIbert-V2/security/advisories/new).
You can include `[AIbert Security]` in the subject. Describe any sensitive materials
first and wait for the maintainers to provide a secure transfer method.

## What to include

Please provide as much of the following as possible:

- affected version, commit, or distribution channel;
- affected platform, component, and configuration;
- reproduction steps, a minimal PoC, or logs, after removing credentials and
  personal data;
- potential impact, exploitation requirements, and any suggested mitigation.

If the issue also involves the independently maintained server, identify the
affected regional endpoint and client version so that we can route it to the
appropriate maintainers. The server is outside this repository, but its
details must not be disclosed in a public issue either.

## Response process

We will acknowledge the report, reproduce it, assess its impact, and update the
report when a fix or mitigation can be disclosed. Our target cadence:
**acknowledgement with an initial assessment within 5 business days**, and a
**90-day coordinated disclosure window** for confirmed vulnerabilities
(adjustable in coordination with the reporter). If you hear nothing for more
than 7 days, please ping us through your deployment’s alternate private channel.

## Contributor notes

- Do not put real user data, access tokens, private keys, or internal endpoints
  in issues, test fixtures, or commits.
- If you accidentally commit sensitive information, report it privately
  immediately. Deleting the file from the working tree does not invalidate
  secrets that may exist in Git history.
- Use public issues for ordinary bugs, documentation problems, and feature
  requests. Do not use the security channel for those topics.
