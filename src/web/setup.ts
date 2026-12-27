import { z } from 'zod';

// Zod likes to generate code to go faster, which our security policy forbids. This turns that off, and
// has to run before the first schema is created, so it is a file of its own that is imported first.
z.config({ jitless: true });
