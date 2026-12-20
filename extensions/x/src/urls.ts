import { LinkifyIt } from "linkify-it";

const links = new LinkifyIt({ fuzzyLink: true });

export function findXUrls(text: string) {
  return (links.match(text) ?? []).filter(
    (match: { schema?: string }) =>
      !match.schema || ["http:", "https:", "//"].includes(match.schema),
  );
}
