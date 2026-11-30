const managedFile = String.raw`(?:file:\/\/)?\/(?:uploads|projects|conversations|Users|home|var\/lib\/altflow|tmp)\/[^\n\r<>"'\x60，。；！？（）\[\]{}]*?\.(?:md|txt|docx?|pdf|xlsx?|pptx?|csv|json|png|jpe?g|webp|mp[34]|wav)(?![\w./])`;
const filename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function displayFileReferences(text: string): string {
  return text
    .replace(new RegExp(String.raw`\[[^\]\n]*\]\(<?(${managedFile})>?(?:\s+"[^"\n]*")?\)`, 'gi'), (_, path: string) =>
      filename(path),
    )
    .replace(new RegExp(String.raw`(?<![\w:/])${managedFile}`, 'gi'), filename);
}
