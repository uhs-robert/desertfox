// Text typed in a line may carry any run of spaces, and the line's tokenizer joins words with one space, so the stored name does too. The list chunk reads it to find a renamed row by the name the store keeps.
export const normalize_session_name = (text: string): string => text.split(/\s+/).filter(Boolean).join(" ");
