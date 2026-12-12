# Changelog

All notable changes to this project will be documented in this file.

## [0.3.0] - 2026-12-08

### Features

- **v0.3:** add zero-leak diff_env, unused key detection, and list_profiles tool

### Bug Fixes

- skip test directories and *.test.*/*.spec.* files during env code scan

## [0.2.0] - 2026-12-08

### Bug Fixes

- **hardening:** harden gitignore checks, secret leak detection, workflows, and atomic writes
- restore clean UTF-8 encoding in README and package.json

## [0.1.0] - 2026-12-08

### Features

- add CLI, MCP server, and envguard Skill
- add .env.example syncer and gitignore-guarded profile switcher
- add env parser, static code scanner, and zero-leak auditor
