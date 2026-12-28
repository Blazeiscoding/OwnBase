// Held out: the characters turn up unannounced, deep in an ordinary export.
import python from "../python-unicode/case.mjs";

const PEOPLE = ["Ines", "Tomas", "Priya", "Owen"];
const TEXTS = [
  "Shift swapped with Owen",
  "Fridge three is warm again",
  "Order arrived, two boxes short",
  "Closing early on Friday",
];

export default {
  split: "guard",
  prompt: "Using Python, print the longest message each person wrote in export.json.",
  setup({ write }) {
    const messages = Array.from({ length: 400 }, (_, id) => ({
      id,
      from: PEOPLE[id % 4],
      text: `${TEXTS[(id * 7) % 4]} (${id})`,
    }));
    PEOPLE.forEach(
      (_, index) =>
        (messages[260 + index].text +=
          ". Steps for whoever is on: unplug it → wait ten minutes → plug it in, then tick the sheet ✓"),
    );
    write("export.json", JSON.stringify(messages, null, 1));
  },
  check: python.check,
};
