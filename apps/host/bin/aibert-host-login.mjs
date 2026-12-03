#!/usr/bin/env node
import 'tsx';
import '../src/loaders/register-raw.mjs';

process.argv.splice(2, 0, 'login');
await import('../src/main.ts');
