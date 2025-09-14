// server.js
// This Node.js server uses Express to handle API requests for YouTube video information and downloads.

// Import necessary modules
const express = require('express'); // Web framework for Node.js
const ytdl = require('ytdl-core'); // Library to download YouTube videos
const path = require('path');     // Utility for working with file and directory paths
const fs = require('fs');         // File system module for handling files (though not directly for streaming in this case)

// Initialize the Express application
const app = express();
const PORT = process.env.PORT || 3000; // Define the port for the server to listen on

// Middleware to parse JSON bodies from incoming requests
app.use(express.json());

// Serve static files from the 'public' directory.
// This means that 'index.html', 'style.css', 'script.js' etc., placed in 'public'
// will be accessible directly via the browser.
app.use(express.static(path.join(__dirname, 'public')));

/**
 * Validates if a given URL is a valid YouTube video URL.
 * @param {string} url - The URL to validate.
 * @returns {boolean} - True if the URL is a valid YouTube URL, false otherwise.
 */
function isValidYouTubeUrl(url) {
    // Regular expression to match various YouTube URL formats
    const pattern = /^(https?:\/\/)?(www\.)?(m\.)?(youtube\.com|youtu\.be)\/.+$/;
    return pattern.test(url);
}

/**
 * GET / - Serves the main HTML page.
 * This route is implicitly handled by `express.static` serving `public/index.html`
 * when the root URL is accessed.
 */
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/**
 * POST /formats - Retrieves available formats for a given YouTube video URL.
 * Expects a JSON body with a 'url' field.
 */
app.post('/formats', async (req, res) => {
    const { url } = req.body; // Extract the URL from the request body

    // Validate the presence and format of the URL
    if (!url || !isValidYouTubeUrl(url)) {
        return res.status(400).json({ error: 'Invalid or missing YouTube URL' });
    }

    try {
        // Get video information without downloading
        const info = await ytdl.getInfo(url);

        const formats = [];
        const seenLabels = new Set(); // To store unique format labels to avoid duplicates

        // Iterate through the available formats
        for (const f of info.formats) {
            // Skip formats without a format ID or if it's a WebM video (as per Python example)
            if (!f.format_id || f.container === 'webm') {
                continue;
            }

            // Determine video and audio codecs
            const vcodec = f.hasVideo ? (f.videoCodec || 'none') : 'none';
            const acodec = f.hasAudio ? (f.audioCodec || 'none') : 'none';

            // Get file size (prefer content length, then content length approximation)
            const contentLength = parseInt(f.contentLength, 10);
            const sizeBytes = contentLength || (f.approxDurationMs && f.averageBitrate ? (f.approxDurationMs / 1000 * f.averageBitrate / 8) : null);

            // Skip formats with unknown size
            if (!sizeBytes) {
                continue;
            }

            const sizeMb = `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`; // Format size to MB

            let label;
            // Construct the label based on video/audio presence
            if (vcodec !== 'none' && acodec !== 'none') {
                label = `${f.qualityLabel || 'unknown'} (video + audio) - ${sizeMb}`;
            } else if (vcodec !== 'none') {
                label = `${f.qualityLabel || 'unknown'} - ${sizeMb}`;
            } else if (acodec !== 'none') {
                label = `${f.audioBitrate || 'unknown'}kbps (audio only) - ${sizeMb}`;
            } else {
                continue; // Skip formats that are neither video nor audio
            }

            const labelKey = `${label}-${f.container}`; // Create a unique key for the label and container
            if (seenLabels.has(labelKey)) {
                continue; // Skip if this label/container combination has already been added
            }
            seenLabels.add(labelKey);

            formats.push({
                format_id: f.format_id,
                ext: f.container, // Use container as extension
                label: label,
                quality: f.qualityLabel, // Store quality label for sorting
                hasVideo: f.hasVideo,
                hasAudio: f.hasAudio
            });
        }

        // Sort formats from highest to lowest quality.
        // Prioritize combined video+audio, then video only, then audio only.
        // Within each category, sort by quality label (e.g., 1080p > 720p) or audio bitrate.
        formats.sort((a, b) => {
            // Combined video+audio first
            if (a.hasVideo && a.hasAudio && (!b.hasVideo || !b.hasAudio)) return -1;
            if ((!a.hasVideo || !a.hasAudio) && b.hasVideo && b.hasAudio) return 1;

            // Then video only
            if (a.hasVideo && !a.hasAudio && (!b.hasVideo || b.hasAudio)) return -1;
            if ((!a.hasVideo || a.hasAudio) && b.hasVideo && !b.hasAudio) return 1;

            // Extract numeric quality for video formats (e.g., '1080p' -> 1080)
            const getNumericQuality = (label) => {
                const match = label.match(/(\d+)p/);
                return match ? parseInt(match[1], 10) : 0;
            };

            const aQuality = getNumericQuality(a.label);
            const bQuality = getNumericQuality(b.label);

            if (aQuality !== bQuality) {
                return bQuality - aQuality; // Sort by quality (descending)
            }

            // For audio, sort by bitrate if available
            const getNumericBitrate = (label) => {
                const match = label.match(/(\d+)kbps/);
                return match ? parseInt(match[1], 10) : 0;
            };

            const aBitrate = getNumericBitrate(a.label);
            const bBitrate = getNumericBitrate(b.label);

            if (aBitrate !== bBitrate) {
                return bBitrate - aBitrate; // Sort by bitrate (descending)
            }

            return 0; // Maintain original order if qualities/bitrates are the same
        });

        res.json({ formats }); // Send the sorted formats as a JSON response

    } catch (error) {
        console.error('Error fetching formats:', error.message);
        // Handle specific ytdl-core errors if needed, e.g., video not found, age-restricted
        let errorMessage = 'Failed to retrieve formats.';
        if (error.message.includes('No video id found')) {
            errorMessage = 'Could not find video information for the provided URL. It might be invalid or private.';
        } else if (error.message.includes('This video is unavailable')) {
            errorMessage = 'This video is unavailable or restricted.';
        }
        res.status(500).json({ error: errorMessage });
    }
});

/**
 * POST /download - Streams the selected YouTube video format to the client.
 * Expects a JSON body with 'url' and 'format_id' fields.
 */
app.post('/download', async (req, res) => {
    const { url, format_id } = req.body; // Extract URL and format_id from the request body

    // Validate inputs
    if (!url || !isValidYouTubeUrl(url)) {
        return res.status(400).json({ error: 'Invalid or missing YouTube URL' });
    }
    if (!format_id) {
        return res.status(400).json({ error: 'Missing format_id' });
    }

    try {
        // Get video information to determine the filename
        const info = await ytdl.getInfo(url);
        const videoTitle = info.videoDetails.title.replace(/[^\w\s.-]/g, ''); // Sanitize title for filename
        const format = info.formats.find(f => f.format_id === format_id);

        if (!format) {
            return res.status(404).json({ error: 'Selected format not found.' });
        }

        const ext = format.container || 'mp4'; // Use container as extension, default to mp4
        const filename = `${videoTitle}.${ext}`;

        // Set response headers for file download
        res.header('Content-Disposition', `attachment; filename="${filename}"`);
        res.header('Content-Type', `video/${ext}`); // Set appropriate MIME type

        // Create a readable stream for the video download using ytdl-core
        // The `format` option ensures the specific quality/format is downloaded.
        const videoStream = ytdl(url, { format: format_id });

        // Pipe the video stream directly to the response object.
        // This streams the video data to the client as it's being downloaded,
        // which is efficient for large files and avoids storing the whole file in memory.
        videoStream.pipe(res);

        // Handle errors during streaming
        videoStream.on('error', (error) => {
            console.error('Error during video streaming:', error.message);
            if (!res.headersSent) { // Only send error if headers haven't been sent yet
                res.status(500).json({ error: `Error downloading video: ${error.message}` });
            }
        });

        // Handle stream completion
        videoStream.on('end', () => {
            console.log(`Successfully streamed: ${filename}`);
        });

    } catch (error) {
        console.error('Error initiating download:', error.message);
        let errorMessage = 'Failed to initiate download.';
        if (error.message.includes('No video id found')) {
            errorMessage = 'Could not find video information for the provided URL.';
        } else if (error.message.includes('This video is unavailable')) {
            errorMessage = 'This video is unavailable or restricted.';
        }
        res.status(500).json({ error: errorMessage });
    }
});

// Start the server and listen for incoming requests
app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});
