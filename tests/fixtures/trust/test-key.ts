/**
 * The installation key every test uses. It's a fixed, patterned value, not a secret: tests need a key that's the same
 * in every process (the template database is sealed with it once), and anyone can see it's not a real one.
 */
export const TEST_MASTER_KEY = "cpk1.1.CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY";
