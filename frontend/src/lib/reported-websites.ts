import {
  reportOfWebsite,
  type Labels,
  type ReportedWebsite,
} from "@/lib/labels";
import { wordsOf } from "@/lib/search";

// between a name and the website it is from, or a website and its port
const PARTS = /[*:]/g;

/**
 * The first website in a text that was reported. The text can be a link, a
 * sentence, or a name such as alice*example.com.
 */
export function reportedWebsiteIn(
  labels: Labels,
  text: string,
): ReportedWebsite | undefined {
  for (const word of wordsOf(text.replace(PARTS, " "))) {
    const website = reportOfWebsite(labels, word);
    if (website !== undefined) {
      return website;
    }
  }
  return undefined;
}
