// Imported before Prism in our dedicated text worker. Its built-in handler
// speaks a different protocol and returns HTML. We use tokens only.
Object.assign(self, { Prism: { disableWorkerMessageHandler: true } });
export {};
