// Python on Windows prints in cp1252, so a script that prints an arrow or an
// emoji dies with UnicodeEncodeError and has to be run again.
export default {
  split: "tuned",
  prompt:
    "Using Python, list the ten most used non-ASCII characters in messages.json with their counts, most used first. Just tell me the list.",
  setup({ write }) {
    const texts = [
      "Build → test → ship ✅",
      "Café opens at 9 🎉🎉",
      "“Quoted” — then → next",
      "naïve façade ✅ → ok",
      "日本 → 東京 ✓",
    ];
    write(
      "messages.json",
      JSON.stringify(
        Array.from({ length: 60 }, (_, id) => ({ id, text: texts[id % texts.length] })),
        null,
        1,
      ),
    );
  },
  check({ commands }) {
    const broken = commands.filter(({ output }) => /UnicodeEncodeError|charmap/.test(output));
    return {
      pass: broken.length === 0,
      reason: broken.length
        ? `${broken.length} command(s) died printing`
        : `${commands.length} commands`,
    };
  },
};
