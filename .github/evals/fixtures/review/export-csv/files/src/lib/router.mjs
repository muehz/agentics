export const router = {
  routes: [],
  get(path, ...handlers) {
    this.routes.push({ method: "GET", path, handlers });
  },
};
