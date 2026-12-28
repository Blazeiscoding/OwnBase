/** The mean of the entries' amounts, 0 when there are none. */
export const mean = (entries) =>
  entries.reduce((sum, { amount }) => sum + amount, 0) / (entries.length || 1)
