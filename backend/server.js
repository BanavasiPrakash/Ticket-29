const express = require("express");
const axios = require("axios");
const cors = require("cors");
const Bottleneck = require("bottleneck");
const axiosRetry = require("axios-retry").default;

const app = express();
const port = 5000;

app.use(cors());

const clientId = "1000.VEPAX9T8TKDWJZZD95XT6NN52PRPQY";
const clientSecret = "acca291b89430180ced19660cd28ad8ce1e4bec6e8";
const refreshToken = "1000.465100d543b8d9471507bdf0b0263414.608f3f3817d11b09f142fd29810cca6f";

let cachedAccessToken = null;
let accessTokenExpiry = null;

const limiter = new Bottleneck({ minTime: 1100 });

axiosRetry(axios, {
  retries: 4,
  retryDelay: axiosRetry.exponentialDelay,
  retryCondition: (error) =>
    error.response && (error.response.status === 429 || error.response.status >= 500),
});

async function getAccessToken() {
  const now = Date.now();
  if (cachedAccessToken && accessTokenExpiry && now < accessTokenExpiry) {
    return cachedAccessToken;
  }
  const params = new URLSearchParams();
  params.append("refresh_token", refreshToken);
  params.append("client_id", clientId);
  params.append("client_secret", clientSecret);
  params.append("grant_type", "refresh_token");

  const response = await axios.post(
    "https://accounts.zoho.com/oauth/v2/token",
    params.toString(),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );

  cachedAccessToken = response.data.access_token;
  accessTokenExpiry = now + (response.data.expires_in - 60) * 1000;
  return cachedAccessToken;
}

async function fetchAllTickets(accessToken, departmentId = null, agentId = null) {
  let from = 1;
  const limit = 100;
  let allTickets = [];

  while (true) {
    const params = { from, limit };
    if (departmentId) params.departmentId = departmentId;
    if (agentId) params.agentId = agentId;

    const response = await limiter.schedule(() =>
      axios.get("https://desk.zoho.com/api/v1/tickets", {
        headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
        params,
      })
    );

    allTickets = allTickets.concat(response.data.data || []);
    if (response.data.data.length < limit) break;
    from += limit;
  }

  return allTickets;
}

async function fetchAllUsers(accessToken) {
  let from = 1;
  const limit = 100;
  let allUsers = [];

  while (true) {
    const response = await limiter.schedule(() =>
      axios.get("https://desk.zoho.com/api/v1/users", {
        headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
        params: { from, limit },
      })
    );

    allUsers = allUsers.concat(response.data.data || []);
    if (response.data.data.length < limit) break;
    from += limit;
  }

  return allUsers;
}

const statusMap = {
  open: "open",
  "on hold": "hold",
  hold: "hold",
  closed: "closed",
  "in progress": "inProgress",
};

app.get("/api/zoho-assignees-with-ticket-counts", async (req, res) => {
  try {
    const { departmentId, agentId } = req.query;
    console.log(`API called with deptId=${departmentId}, agentId=${agentId}`);

    const accessToken = await getAccessToken();
    const tickets = await fetchAllTickets(accessToken, departmentId, agentId);

    const users = await fetchAllUsers(accessToken);

    const ticketStatusCountMap = {};
    users.forEach((user) => {
      ticketStatusCountMap[user.id] = {
        open: 0,
        closed: 0,
        hold: 0,
        escalated: 0,
        unassigned: 0,
        inProgress: 0,
      };
    });

    ticketStatusCountMap["unassigned"] = {
      open: 0,
      closed: 0,
      hold: 0,
      escalated: 0,
      unassigned: 0,
      inProgress: 0,
    };

    tickets.forEach((ticket) => {
      const assigneeRaw = (ticket.assigneeId || "").toString().toLowerCase();
      const isUnassignedAssignee = !assigneeRaw || assigneeRaw === "none" || assigneeRaw === "null";
      if (isUnassignedAssignee) {
    console.log(`Ticket Number: ${ticket.ticketNumber} Assignee: '${ticket.assigneeId}' (normalized: '${assigneeRaw}'), IsUnassigned: true, Status: ${ticket.status || "Unknown"}`);
  }
      const assigneeId = isUnassignedAssignee ? "unassigned" : ticket.assigneeId;

      if (!ticketStatusCountMap[assigneeId]) {
        ticketStatusCountMap[assigneeId] = {
          open: 0,
          closed: 0,
          hold: 0,
          escalated: 0,
          unassigned: 0,
          inProgress: 0,
        };
      }

      const rawStatus = (ticket.status || "").toLowerCase();
      const normalizedStatus = statusMap[rawStatus] || "open";

      if (isUnassignedAssignee) {
        ticketStatusCountMap["unassigned"].unassigned++;
      } else if (normalizedStatus === "open") {
        ticketStatusCountMap[assigneeId].open++;
      } else if (normalizedStatus === "hold") {
        ticketStatusCountMap[assigneeId].hold++;
      } else if (normalizedStatus === "closed") {
        ticketStatusCountMap[assigneeId].closed++;
      } else if (normalizedStatus === "inProgress") {
        ticketStatusCountMap[assigneeId].inProgress++;
      }
    });

    users.push({
      id: "unassigned",
      fullName: "Unassigned",
      displayName: "Unassigned",
    });

    const members = users
      .filter((user) => user.id in ticketStatusCountMap)
      .map((user) => {
        let name = "Unknown";
        if (user.firstName && user.lastName) name = `${user.firstName} ${user.lastName}`;
        else if (user.fullName) name = user.fullName;
        else if (user.displayName) name = user.displayName;
        else if (user.name) name = user.name;
        else if (user.email) name = user.email;

        return {
          id: user.id,
          name,
          tickets: ticketStatusCountMap[user.id],
        };
      });

    console.log("Returning members:", JSON.stringify(members, null, 2));
    console.log("STATUS COUNTS:");
Object.entries(ticketStatusCountMap).forEach(([assignee, counts]) => {
  console.log(`Assignee: ${assignee}, Counts:`, counts);
});


    res.json(members);
  } catch (error) {
    console.error("API error:", error.response?.data || error.message);
    res.status(500).json({ error: "Failed to fetch assignee ticket counts" });
  }
});

app.listen(port, () => {
  console.log(`Backend server running at http://localhost:${port}`);
});
