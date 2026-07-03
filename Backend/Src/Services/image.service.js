import axios from "axios";

const cache = new Map();

export async function getPlaceImage(placeName) {
  if (!placeName) return null;

  if (cache.has(placeName)) {
    return cache.get(placeName);
  }

  try {
    // Search Wikipedia page
    const search = await axios.get(
      "https://en.wikipedia.org/w/api.php",
      {
        params: {
          action: "query",
          list: "search",
          srsearch: placeName,
          format: "json",
        },
        timeout: 5000,
      }
    );

    const page = search.data?.query?.search?.[0];

    if (!page) {
      cache.set(placeName, null);
      return null;
    }

    // Fetch thumbnail
    const image = await axios.get(
      "https://en.wikipedia.org/w/api.php",
      {
        params: {
          action: "query",
          prop: "pageimages",
          titles: page.title,
          pithumbsize: 700,
          format: "json",
        },
        timeout: 5000,
      }
    );

    const pages = image.data.query.pages;

    const first = Object.values(pages)[0];

    const url =
      first?.thumbnail?.source ?? null;

    cache.set(placeName, url);

    return url;

  } catch (err) {

    console.log(
      "Wikipedia image failed:",
      placeName
    );

    cache.set(placeName, null);

    return null;
  }
}