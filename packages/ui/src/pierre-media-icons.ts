/** Reuse Trees' image silhouette and 30% background for media files. */
export const videoIconName = "file-tree-media-video";
export const mediaIconSprite = `<svg data-icon-sprite aria-hidden="true" width="0" height="0">
  <symbol id="${videoIconName}" viewBox="0 0 16 16">
    <g style="color:var(--trees-file-icon-color-video,light-dark(#a631be,#d568ea))">
      <rect x="1" y="2" width="14" height="12" rx="2.5" fill="currentColor" class="bg" opacity=".3"/>
      <path fill="currentColor" d="M6 5v6l5-3z" class="fg"/>
    </g>
  </symbol>
</svg>`;
export const pierreFileIcons = {
  set: "complete" as const,
  colored: true,
  spriteSheet: mediaIconSprite,
  byFileExtension: Object.fromEntries(
    "mp4 m4v webm ogv mov mkv avi mpg mpeg wmv 3gp"
      .split(" ")
      .map((extension) => [
        extension,
        { name: videoIconName, viewBox: "0 0 16 16" },
      ]),
  ),
};
