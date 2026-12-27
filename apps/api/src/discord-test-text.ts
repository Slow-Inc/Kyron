interface Part {
  content?: string;
  label?: string;
  components?: readonly Part[];
  accessory?: Part;
}

/** For tests: the text and the buttons in a Discord message, in the order that a reader sees. */
export const partsOf = (message: unknown): Part[] => {
  const { components = [], accessory } = (message ?? {}) as Part;
  return [...components, ...(accessory ? [accessory] : [])].flatMap((part) => [
    part,
    ...partsOf(part),
  ]);
};

/** For tests: all text in a Discord message, without the labels of its buttons. */
export const textOf = (message: unknown): string =>
  partsOf(message)
    .flatMap(({ content }) => content ?? [])
    .join("\n");
