const BookingModel = require('../Models/BookingModel');
const WasherModel = require('../../Shops/Model/WasherModel')
const {checkBookings,addBookings,updateBooking,isSlotConflicting} = require('../Repo/BookingRepo')
const WorkingHours = require('../../Shops/Model/WorkingHours')
const mongoose = require('mongoose');
const redisClient = require('../../Config/redis')
const ShopModel = require('../../Shops/Model/ShopModel');
const UserModel = require('../../Auth/Model/UserModel');

module.exports.checkAvailable = async (data) => { 
    try {
        let checkByDate = data.Date
        let available = await checkBookings(checkByDate)
        //find  the time is also avaible
    } catch (error) {
        console.log(error);
        return false;
    }
};

const assignShopOwner = async (
  shopId,
  bookingDate,
  startTime,
  endTime
) => {
   console.log(shopId, "SHOPID")

  const shopObjectId = new mongoose.Types.ObjectId(shopId);


  // const shop = await ShopModel.findById(shopObjectId).select("ShopOwnerId");
    const shop = await ShopModel.findById(shopObjectId)
    console.log("shopData-------------------------",shop)
    console.log("SHOP OWNER ID",shop.ShopOwnerId)

  if (!shop || !shop.ShopOwnerId) {
    console.log("the owner is not available")
    return null; // shop or owner not found
  }

  const ShopOwnerId = shop.ShopOwnerId;

  // 2️⃣ Check if shop owner has any booking conflict
  const conflict = await BookingModel.findOne({
    shopId: shopObjectId,
    washerId: new mongoose.Types.ObjectId(ShopOwnerId), // owner is the person
    bookingDate,
    bookingStatus: { $in: ["pending", "confirmed"] },
    "timeSlot.startingTime": { $lt: endTime },
    "timeSlot.endingTime": { $gt: startTime }
  });

  // 3️⃣ If free → return ownerId, else null
  return conflict ? null : ShopOwnerId;
};


const handleReferralReward = async (booking) => {

  const userB = await UserModel.findById(booking.userId);

  if (!userB || userB.hasCompletedFirstBooking) return;

  // Mark B's first booking completed
  userB.hasCompletedFirstBooking = true;
  await userB.save();

  if (!userB.referredBy) return;

  const userA = await UserModel.findById(userB.referredBy);
  if (!userA) return;

  // Increase completed referral count
  userA.referralCompletedCount += 1;

  // Calculate discount based on count
  const count = userA.referralCompletedCount;

  if (count < 5) {
    userA.referralDiscountAmount = count;
  } else if (count === 5) {
    userA.referralDiscountAmount = 10;
  } else {
    // After 5, you can restart cycle or cap it
    userA.referralDiscountAmount = 10;
  }

  await userA.save();
  console.log("USER A",userA)
};





const assignWasher = async (startTime, endTime, bookingDate, shopId) => {
  // 1️⃣ Find all bookings that overlap with this time slot
  const overlappingBookings = await BookingModel.find({
    shopId: new mongoose.Types.ObjectId(shopId),
    bookingDate: bookingDate,
    bookingStatus: { $in: ["pending", "confirmed"] },

    // TIME OVERLAP CONDITION
    $or: [
      {
        "timeSlot.startingTime": { $lt: endTime },
        "timeSlot.endingTime": { $gt: startTime }
      }
    ]
  }).select("washerId");

  // 2️⃣ Extract busy washer IDs
  const busyWasherIds = overlappingBookings.map(
    b => b.washerId.toString()
  );

  // 3️⃣ Fetch all washers of the shop
  const shopWashers = await WasherModel.find({
    shopId: new mongoose.Types.ObjectId(shopId)
  });

  // 4️⃣ Filter free washers
  const freeWashers = shopWashers.filter(
    washer => !busyWasherIds.includes(washer._id.toString())
  );

  // 5️⃣ No washer available
  if (freeWashers.length === 0) {
    // throw new Error("No washer available for selected time slot");
    return null;
  }

  // 6️⃣ Assign washer (simple strategy)
  return freeWashers[0]; // later you can change strategy
};




module.exports.bookNow = async (data, decodedValue) => {
  let lockKey = null; // we will set this and clean it in finally

  try {
    data.userId = decodedValue.id;

    console.log("BOOKING DATA FROM FRONTEND:", data);

    // Validate dates
    const startTime = new Date(data.timeSlot.startingTime);
    const endTime = new Date(data.timeSlot.endingTime);

    if (isNaN(startTime.valueOf()) || isNaN(endTime.valueOf())) {
      throw new Error("Invalid time slot provided");
    }

    // ────────────────────────────────────────────────
    //           REDIS LOCK – prevent double booking
    // ────────────────────────────────────────────────
    
    // Use SHOP level lock → safe when washerId can be null / auto-assigned
    const dateStr = data.bookingDate.split('T')[0]; // YYYY-MM-DD
    const startTimeStr = startTime.toISOString();   // full ISO for precision (or use minutes if you prefer)

    lockKey = `lock:shop:${data.shopId}:${dateStr}:${startTimeStr}`;

    // Try to acquire lock (only one request wins; skip if Redis is unavailable)
    let lockAcquired = true;
    if (redisClient && redisClient.isReady) {
      try {
        lockAcquired = await redisClient.set(lockKey, 'locked', {
          NX: true,    // set only if NOT exists
          EX: 20       // 20 seconds – enough for payment flow start + safety
        });
      } catch (redisErr) {
        console.warn("Redis lock skipped:", redisErr.message);
        lockAcquired = true;
      }
    }

    if (!lockAcquired) {
      throw new Error(
        "This time slot is being booked right now by someone else. " +
        "Please wait 5–10 seconds and try again."
      );
    }

    // ────────────────────────────────────────────────
    //           CRITICAL SECTION – only one at a time
    // ────────────────────────────────────────────────

    const shopId = data.shopId;
    const shopData = await ShopModel.findById(shopId);
    if (!shopData) {
      throw new Error("Shop not found in database");
    }
    const shopOwnerId = shopData.ShopOwnerId;

    // Step 1: Check shop's concurrent slot capacity for this vehicle type
    const vehicleType = data.vehicle || "Car";
    const capacity = Number(shopData.slotCapacity?.[vehicleType] ?? 1);
    if (capacity <= 0) {
      throw new Error(`No ${vehicleType} wash slots are enabled at this center.`);
    }

    const overlappingCount = await BookingModel.countDocuments({
      shopId: new mongoose.Types.ObjectId(shopId),
      vehicle: vehicleType,
      bookingStatus: { $in: ["pending", "confirmed"] },
      "timeSlot.startingTime": { $lt: endTime },
      "timeSlot.endingTime": { $gt: startTime }
    });

    if (overlappingCount >= capacity) {
      throw new Error(`All ${capacity} ${vehicleType} slot(s) for this time are already booked.`);
    }

    // Step 2: Assign washer if not selected (fallback to shopOwnerId when capacity allows)
    let assignedWasherId = data.washerId;
    if (!assignedWasherId) {
      const washer = await assignWasher(
        startTime,
        endTime,
        data.bookingDate,
        data.shopId
      );
      assignedWasherId = washer?._id || shopOwnerId;
    }

    if (!assignedWasherId) {
      throw new Error("No available washer found for this time.");
    }

    // Step 3: Prepare booking data
    const bookingData = {
      washerId: new mongoose.Types.ObjectId(assignedWasherId),
      userId: new mongoose.Types.ObjectId(data.userId),
      shopId: new mongoose.Types.ObjectId(shopId),
      shopOwnerId: shopOwnerId || null,
      vehicle: vehicleType,
      serviceType: data.serviceType || "center",
      serviceIds: data.serviceIds?.map(id => new mongoose.Types.ObjectId(id)) || [],
      services: data.services?.map(service => ({
        id: new mongoose.Types.ObjectId(service.id),
        name: service.name,
        price: service.price,
        duration: service.duration
      })) || [],

      bookingDate: new Date(data.bookingDate),
      timeSlot: {
        startingTime: startTime,
        endingTime: endTime
      },

      totalPrice: data.totalPrice,
      totalDuration: data.totalDuration,

      paymentType: data.paymentType,
      amountToPay: data.amountToPay,
      remainingAmount: data.remainingAmount,
      currency: data.currency,

      bookingTimestamp: new Date(),
      bookingStatus: "pending",
      paymentStatus:
        data.paymentType === "advance"
          ? (data.remainingAmount > 0 ? "partial" : "paid")
          : "unpaid",

      amountPaid: data.paymentType === "advance" ? data.amountToPay : 0,

      createdAt: new Date()
    };

    console.log("Final BOOKING DATA to save:", bookingData);

    // Step 4: Save to database
    const newBooking = await addBookings(bookingData);


    // ────────────────────────────────────────────────
    //           RELEASE THE LOCK
    // ────────────────────────────────────────────────
    await redisClient.del(lockKey);

    await handleReferralReward(newBooking)
    console.log('CALLED HANDLER')
    return newBooking;

  } catch (error) {
    // Always release lock if we got it (even on error)
    if (lockKey) {
      await redisClient.del(lockKey).catch(() => {
        console.log("Lock release failed (already gone or error)");
      });
    }

    console.error("Booking error:", error.message);
    throw error; // let the controller catch it and send 401/400
  }
};


module.exports.bookingCompletion = async (details) => {
  try {
    const {
      bookingId,
      razorpay_payment_id,
      paymentType,
      amount
    } = details;

    const updatedBooking = await updateBooking({
      bookingId,
      paymentId: razorpay_payment_id,
      paymentType,
      amountPaid: Number(amount),
      totalPrice: Number(details.totalPrice || amount)
    });

    return updatedBooking;
  } catch (error) {
    console.error('bookingCompletion error:', error);
    throw error;
  }
}  






function toISTHHMM(date) {
  const options = { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  return new Date(date).toLocaleTimeString("en-IN", options);
}

function formatMinutes(min) {
  const h = Math.floor(min / 60).toString().padStart(2, "0");
  const m = (min % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

module.exports.getWasherFullSchedule = async (washerId, bookingDate, shopId) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(shopId) || !mongoose.Types.ObjectId.isValid(washerId)) {
      return { success: false, message: "Invalid washerId or shopId" };
    }

    // === FIX 1: Correctly define the full day in IST using explicit +05:30 offset ===
    const startOfDayIST = new Date(`${bookingDate}T00:00:00+05:30`);     // 00:00:00 IST
    const endOfDayIST   = new Date(`${bookingDate}T23:59:59.999+05:30`); // 23:59:59.999 IST

    // Optional: Log for debugging (remove in production)
    // console.log("Query Range (UTC):", startOfDayIST.toISOString(), "→", endOfDayIST.toISOString());

    const workingHours = await WorkingHours.findOne({ shop: new mongoose.Types.ObjectId(shopId) }).lean();
    if (!workingHours) return { success: false, message: "Working hours not found for this shop" };

    // === FIX 2: Calculate dayOfWeek correctly in IST (independent of server timezone) ===
    const istOffsetMs = 5.5 * 60 * 60 * 1000; // +05:30 in milliseconds
    const istTimeMs = startOfDayIST.getTime() + istOffsetMs;
    const dayOfWeek = new Date(istTimeMs).getUTCDay(); // 0 = Sunday, 6 = Saturday

    const daySchedule = workingHours.days.find(d => d.day === dayOfWeek);
    if (!daySchedule || daySchedule.isClosed) {
      return { success: false, message: "Shop is closed on this day" };
    }

    const workStart = daySchedule.open;   // in minutes (e.g., 600 for 10:00)
    const workEnd = daySchedule.close;    // in minutes (e.g., 1200 for 20:00)
    const breaks = daySchedule.breaks || [];

    // === Use the fixed IST range in the query ===
    const bookings = await BookingModel.find({
      washerId: new mongoose.Types.ObjectId(washerId),
      bookingDate: { $gte: startOfDayIST, $lte: endOfDayIST },
      bookingStatus: { $in: ["pending", "confirmed"] }
    }).sort({ "timeSlot.startingTime": 1 }).lean();

    const bookingSlots = bookings.map(b => {
      const startIST = toISTHHMM(b.timeSlot.startingTime);
      const endIST = toISTHHMM(b.timeSlot.endingTime);
      const [sh, sm] = startIST.split(":").map(Number);
      const [eh, em] = endIST.split(":").map(Number);
      return {
        ...b,
        startTime: startIST,
        endTime: endIST,
        startMin: sh * 60 + sm,
        endMin: eh * 60 + em
      };
    });

    const breakSlots = breaks.map(br => ({
      startMin: br.start,
      endMin: br.end,
      startTime: formatMinutes(br.start),
      endTime: formatMinutes(br.end)
    }));

    const allSlots = [
      ...bookingSlots.map(b => ({ startMin: b.startMin, endMin: b.endMin, type: "booking" })),
      ...breakSlots.map(b => ({ ...b, type: "break" }))
    ].sort((a, b) => a.startMin - b.startMin);

    const freeSlots = [];
    let currentPos = workStart;
    for (const slot of allSlots) {
      if (slot.startMin > currentPos) {
        freeSlots.push({
          from: formatMinutes(currentPos),
          to: formatMinutes(slot.startMin),
          minutes: slot.startMin - currentPos
        });
      }
      currentPos = Math.max(currentPos, slot.endMin);
    }
    if (currentPos < workEnd) {
      freeSlots.push({
        from: formatMinutes(currentPos),
        to: formatMinutes(workEnd),
        minutes: workEnd - currentPos
      });
    }

    const schedule = {
      date: bookingDate,
      workHours: { from: formatMinutes(workStart), to: formatMinutes(workEnd) },
      breaks: breakSlots,
      bookings: bookingSlots.map(b => ({
        startTime: b.startTime,
        endTime: b.endTime,
        userId: b.userId,
        bookingStatus: b.bookingStatus
      })),
      freeSlots
    };

    return { success: true, schedule };

  } catch (err) {
    console.error("Error in getWasherFullSchedule:", err);
    return { success: false, error: err.message };
  }
};

module.exports.getShopAvailableSlots = async (shopId, bookingDate, vehicle) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(shopId)) {
      return { success: false, message: "Invalid shopId" };
    }

    // Input date is YYYY-MM-DD (e.g., "2026-01-01")
    const startOfDayUTC = new Date(`${bookingDate}T00:00:00.000Z`);
    const endOfDayUTC = new Date(`${bookingDate}T23:59:59.999Z`);

    // ---- Get shop capacity & working hours ----
    const [shopDoc, workingHours] = await Promise.all([
      ShopModel.findById(shopId).select("slotCapacity").lean(),
      WorkingHours.findOne({ shop: new mongoose.Types.ObjectId(shopId) }).lean(),
    ]);

    if (!workingHours) {
      return { success: false, message: "Working hours not found" };
    }

    const vehicleType = vehicle || "Car";
    const slotCapacity = shopDoc?.slotCapacity || { Car: 1, Bike: 1, "Heavy Vehicle": 1 };
    const capacity = Number(slotCapacity[vehicleType] ?? 1);

    // Determine day of week in IST (India uses IST = UTC+5:30)
    const dayOfWeek = new Date(startOfDayUTC.getTime() + 5.5 * 60 * 60 * 1000).getUTCDay();

    const daySchedule = workingHours.days.find(d => d.day === dayOfWeek);
    if (!daySchedule || daySchedule.isClosed || capacity <= 0) {
      return {
        success: true,
        schedule: {
          date: bookingDate,
          workHours: { from: daySchedule?.isClosed ? "closed" : formatMinutes(daySchedule?.open || 540), to: daySchedule?.isClosed ? "closed" : formatMinutes(daySchedule?.close || 1020) },
          breaks: [],
          bookings: [],
          freeSlots: [],
          slots: { morning: [], afternoon: [] },
          capacity,
          slotCapacity
        }
      };
    }

    const workStartMin = daySchedule.open;   // e.g., 540 for 09:00
    const workEndMin   = daySchedule.close;  // e.g., 1020 for 17:00
    const breaks = daySchedule.breaks || [];

    const breakSlots = breaks.map(br => ({
      startMin: br.start,
      endMin: br.end
    }));

    // ---- Fetch active bookings for this shop, date, and vehicle type ----
    const bookingFilter = {
      shopId: new mongoose.Types.ObjectId(shopId),
      bookingDate: { $gte: startOfDayUTC, $lte: endOfDayUTC },
      bookingStatus: { $in: ["pending", "confirmed"] },
      ...(vehicle ? { vehicle: vehicleType } : {})
    };

    const bookings = await BookingModel.find(bookingFilter)
      .sort({ "timeSlot.startingTime": 1 })
      .lean();

    const bookingSlots = bookings.map(booking => {
      const startLocal = new Date(booking.timeSlot.startingTime);
      const endLocal = new Date(booking.timeSlot.endingTime);
      const startMin = startLocal.getHours() * 60 + startLocal.getMinutes();
      const endMin = endLocal.getHours() * 60 + endLocal.getMinutes();
      return { startMin, endMin };
    });

    const formatTime12h = (minutes) => {
      let hours = Math.floor(minutes / 60);
      const mins = String(minutes % 60).padStart(2, '0');
      const period = hours >= 12 ? 'PM' : 'AM';
      hours = hours % 12 || 12;
      return `${hours}:${mins} ${period}`;
    };

    // ---- Build 30-minute slots, hiding any slot that reached capacity ----
    const morning = [];
    const afternoon = [];

    for (let slotStart = workStartMin; slotStart + 30 <= workEndMin; slotStart += 30) {
      const slotEnd = slotStart + 30;
      const inBreak = breakSlots.some(br => br.startMin < slotEnd && br.endMin > slotStart);
      if (inBreak) continue;

      const overlappingCount = bookingSlots.filter(
        b => b.startMin < slotEnd && b.endMin > slotStart
      ).length;

      const remaining = capacity - overlappingCount;
      if (remaining <= 0) continue; // Hide full slots!

      const slotObj = {
        time: formatTime12h(slotStart),
        availableSlots: remaining
      };

      if (slotStart < 12 * 60) {
        morning.push(slotObj);
      } else {
        afternoon.push(slotObj);
      }
    }

    // Keep freeSlots for backward compatibility
    const freeSlots = [];
    if (morning.length > 0 || afternoon.length > 0) {
      freeSlots.push({
        from: formatMinutes(workStartMin),
        to: formatMinutes(workEndMin),
        minutes: workEndMin - workStartMin
      });
    }

    return {
      success: true,
      schedule: {
        date: bookingDate,
        workHours: {
          from: formatMinutes(workStartMin),
          to: formatMinutes(workEndMin)
        },
        breaks: breaks.map(b => ({
          startMin: b.start,
          endMin: b.end,
          startTime: formatMinutes(b.start),
          endTime: formatMinutes(b.end)
        })),
        bookings: bookings.map(b => ({
          washerId: b.washerId,
          vehicle: b.vehicle,
          timeSlot: {
            startingTime: new Date(b.timeSlot.startingTime).toISOString(),
            endingTime: new Date(b.timeSlot.endingTime).toISOString()
          },
          totalPrice: b.totalPrice,
          bookingStatus: b.bookingStatus
        })),
        freeSlots,
        slots: { morning, afternoon },
        capacity,
        slotCapacity
      }
    };

  } catch (err) {
    console.error("Error in getShopAvailableSlots:", err);
    return { success: false, error: err.message };
  }
};
