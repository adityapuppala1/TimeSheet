/**
 * zod tries once, when the first schema is made, whether it may make functions from text. The policy of the page forbids that and reports it,
 * and the app has the same report from its forms. Off here, and imported before any schema, so that any other report is one of Private chat.
 */
import { z } from "zod";

z.config({ jitless: true });
