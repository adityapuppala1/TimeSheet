/**
 * The candidate's private offer page: /shared/offers/*, with no session. Its own axios instance, like the careers
 * page. The link's token goes in a header only: never in an address, a query or a log.
 */
import axios from "axios";
import { HR_OFFER_TOKEN_HEADER, type HrPublicOffer, type HrPublicOfferAcceptInput, type HrPublicOfferDeclineInput } from "@timesheet/shared";
import { api } from "./api";

const offerClient = () => axios.create({ baseURL: api.defaults.baseURL, withCredentials: false, timeout: 90_000 });
let client: ReturnType<typeof offerClient> | undefined;
const http = () => (client ??= offerClient());
const withToken = (token: string) => ({ headers: { [HR_OFFER_TOKEN_HEADER]: token } });

export const offerLinkApi = {
  get: async (token: string) => (await http().get<HrPublicOffer>("/shared/offers", withToken(token))).data,
  letterPdf: async (token: string) => (await http().get<Blob>("/shared/offers/letter.pdf", { ...withToken(token), responseType: "blob" })).data,
  accept: async (token: string, input: HrPublicOfferAcceptInput) => {
    await http().post("/shared/offers/accept", input, withToken(token));
  },
  decline: async (token: string, input: HrPublicOfferDeclineInput) => {
    await http().post("/shared/offers/decline", input, withToken(token));
  }
};
