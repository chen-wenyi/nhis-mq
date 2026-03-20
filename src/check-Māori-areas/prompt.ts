export const systemPrompt = ``;

export function createUserPrompt(areas: string[]): string {
  return `
Extract structured weather events and potential upgrade risks from the following
MetService Severe Weather Outlook text.

Outlook text:
"""
${areas.join('\n')}
"""
  `;
}
