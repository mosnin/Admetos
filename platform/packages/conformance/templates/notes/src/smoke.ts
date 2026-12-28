// Offline checks exercise the application. The client profiles additionally need a test gateway.
import { CLIENT_PROFILE_RULES, formatResults } from "@admetos/conformance";
import { exerciseNotes } from "./checks.js";

const { suite, delivery, review } = await exerciseNotes();
console.log("One saved note, one receipt and one event.");
console.log(formatResults(suite.results));
if (!suite.ok) throw new Error("Conformance failed");
console.log(formatResults(delivery));
if (delivery.some((check) => !check.ok)) throw new Error("Delivery failed");
const expected = new Set<string>(CLIENT_PROFILE_RULES);
if (review.readyForReview || review.problems.length || review.missingSubscriptions.length ||
    review.unproven.length !== expected.size || review.unproven.some((id) => !expected.has(id))) {
  throw new Error("Unexpected coverage. Check the application and gateway evidence.");
}
console.log("Application checked. Run exerciseNotes with a local test gateway for the client profiles.");
