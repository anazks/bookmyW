  const mongoose = require('mongoose');

// Service Schema
const WasherSchema = new mongoose.Schema(
  {
    
    WasherName: {
      type: String,
      required: true,
      trim: true // Removes extra whitespace
    },
    From: {
      type: String,
      required: true,
      min: 0 // Ensures rate is a positive number
    },
    shopId :{
      type: String,
      required: true,
    },
    shoperId:{
      type: String,
      required: true,
    }
  },
  { timestamps: true } // Automatically adds createdAt and updatedAt fields
);

// Export the Service model
const Washer = mongoose.model('Washer', WasherSchema);
module.exports = Washer;
