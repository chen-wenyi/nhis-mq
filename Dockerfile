# Use the official Node.js image as the base image for the build stage
FROM node:latest AS build

# Set the working directory
WORKDIR /app

# Copy package.json and pnpm-lock.yaml for dependency installation
COPY package.json pnpm-lock.yaml ./

# Install dependencies
RUN npm install -g pnpm && pnpm install

# Copy the rest of the application code
COPY . .

# Build the application
RUN pnpm run build

# Use a smaller image for the production stage
FROM node:latest AS production

# Set the working directory
WORKDIR /app

# Copy only the necessary files from the build stage
COPY --from=build /app/dist ./dist
COPY --from=build /app/.env .env

# Command to run the application
CMD [ "node", "dist/index.js" ]
