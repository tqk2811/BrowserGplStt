/** Fills the place where the GPL's offer of the source code belongs. */
export function showSourceLink(element, sourceUrl) {
    if (/^https?:\/\//.test(sourceUrl ?? "")) {
        const link = document.createElement("a");
        link.href = sourceUrl;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = "Mã nguồn";
        element.replaceChildren(link);
    } else {
        element.textContent = "Mã nguồn chưa được công bố.";
    }
}
