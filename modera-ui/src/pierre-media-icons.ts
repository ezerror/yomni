/** Reuse Trees' filled document silhouette and 40% background for media files. */
export const videoIconName = "file-tree-media-video";
export const mediaIconSprite = `<svg data-icon-sprite aria-hidden="true" width="0" height="0">
  <symbol id="${videoIconName}" viewBox="0 0 16 16">
    <g style="color:var(--trees-file-icon-color-video,light-dark(#a631be,#d568ea))">
      <path fill="currentColor" d="M8 1v3a3 3 0 0 0 3 3h3v5.5a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 2 12.5v-9A2.5 2.5 0 0 1 4.5 1z" class="bg" opacity=".4"/>
      <path fill="currentColor" d="M9.5 1a.5.5 0 0 1 .354.146l4 4A.5.5 0 0 1 14 5.5V6h-3a2 2 0 0 1-2-2V1zM6 8l4.5 2.5L6 13z" class="fg"/>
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
