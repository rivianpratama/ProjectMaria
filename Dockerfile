# Build stage
FROM node:20-slim AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install ALL dependencies (including dev for tsc)
RUN npm ci

# Copy source and build
COPY . .
RUN npm run build

# Production stage
FROM node:20-slim

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install only production dependencies
RUN npm ci --omit=dev

# Copy built files from builder
COPY --from=builder /app/dist ./dist

# Expose port (matches PORT=8080 in the VM .env / Caddy reverse_proxy target)
EXPOSE 8080

# Run as the image's built-in non-root user
USER node

# Start the server
CMD ["node", "dist/index.js"]
